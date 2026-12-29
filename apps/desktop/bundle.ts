// Makes Scrubjay.app for this Mac, ad-hoc signed: `bun run package`. A script, not a packaging tool:
// @electron/asar is the one thing those do that macOS's own tools can't.
import { createHash } from "node:crypto";
import {
	cp,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createPackage, getRawHeader } from "@electron/asar";
import { FuseV1Options, FuseVersion, flipFuses } from "@electron/fuses";
import { $ } from "bun";
import { loadEnv } from "vite";
import { readConfig } from "./src/main/auth/account.ts";

export const BUNDLE_ID = "app.scrubjay.mac";

export function config(env: Record<string, string | undefined>) {
	if (!readConfig(env.MAIN_VITE_SUPABASE_URL, env.MAIN_VITE_SUPABASE_KEY))
		throw new Error(
			"Set MAIN_VITE_SUPABASE_URL and MAIN_VITE_SUPABASE_KEY (see .env.example).",
		);
}

/** What the app runs from, and nothing else: a new kind of file has to be added here. */
const PACKED =
	/^(out\/.*\.(js|cjs|html|css)|resources\/trayTemplate(@2x)?\.png)$/;

/** The made-up values the app's own screens show as examples. */
const EXAMPLES = new Set([
	"your-project.supabase.co",
	"sb_publishable_",
	"sb_publishable_your_key",
]);

async function* packed(project: string) {
	for (const folder of ["out", "resources"])
		for (const entry of await readdir(join(project, folder), {
			recursive: true,
			withFileTypes: true,
		})) {
			const from = join(entry.parentPath, entry.name);
			const path = relative(project, from);
			if (entry.isFile() && PACKED.test(path)) yield { from, path };
		}
}

/** The hosts and keys this Mac's .env files and environment hold for the app. */
function own(project: string) {
	const env = loadEnv("production", project, [
		"MAIN_VITE_",
		"VITE_",
		"SUPABASE_",
	]);
	return Object.entries(env)
		.flatMap(([name, value]) => {
			if (value.startsWith("https://")) return URL.parse(value)?.host ?? value;
			return /_KEY$/.test(name) || /^(sb_|eyJ)/.test(value) ? value : [];
		})
		.filter((value) => value && !EXAMPLES.has(value));
}

/** A build anyone may download carries nobody's project. Says which file does. */
async function refuseProject(project: string) {
	const mine = own(project);
	for await (const { from, path } of packed(project)) {
		const text = await readFile(from, "utf8");
		const found = text.match(
			/[a-z0-9-]+\.supabase\.co\b|sb_publishable_[A-Za-z0-9_-]*/gi,
		);
		// The path only: the value is what mustn't be shown.
		if (
			mine.some((value) => text.includes(value)) ||
			found?.some((value) => !EXAMPLES.has(value))
		)
			throw new Error(`${path} has a project's address or key in it.`);
	}
}

export async function pack(project: string, asar: string) {
	const stage = await mkdtemp(join(tmpdir(), "scrubjay-stage-"));
	for await (const { from, path } of packed(project))
		await cp(from, join(stage, path));
	const { name, productName, version, main } = JSON.parse(
		await readFile(join(project, "package.json"), "utf8"),
	);
	// The name decides the userData folder, so it matches `bun run start`.
	await writeFile(
		join(stage, "package.json"),
		JSON.stringify({ name, productName, version, main }),
	);
	await createPackage(stage, asar);
	await rm(stage, { recursive: true });
}

/** Turns a copy of Electron into the app, from a built `project`. */
export async function bundle(
	project: string,
	app: string,
	{ id = BUNDLE_ID } = {},
) {
	const require = createRequire(import.meta.url);
	const electron = dirname(require.resolve("electron/package.json"));
	await rm(app, { recursive: true, force: true });
	await $`mkdir -p ${dirname(app)} && ditto ${join(electron, "dist/Electron.app")} ${app}`;
	const contents = join(app, "Contents");
	const resources = join(contents, "Resources");
	const set = (plist: string, key: string, value: unknown) =>
		$`plutil -replace ${key} -json ${JSON.stringify(value)} ${plist}`;
	const plist = join(contents, "Info.plist");

	// Electron finds its helpers by the app's name.
	await rename(
		join(contents, "MacOS/Electron"),
		join(contents, "MacOS/Scrubjay"),
	);
	for (const kind of ["", " (GPU)", " (Plugin)", " (Renderer)"]) {
		const old = join(contents, `Frameworks/Electron Helper${kind}.app`);
		const helper = join(contents, `Frameworks/Scrubjay Helper${kind}.app`);
		await rename(old, helper);
		const binaries = join(helper, "Contents/MacOS");
		await rename(
			join(binaries, `Electron Helper${kind}`),
			join(binaries, `Scrubjay Helper${kind}`),
		);
		const info = join(helper, "Contents/Info.plist");
		for (const key of [
			"CFBundleName",
			"CFBundleDisplayName",
			"CFBundleExecutable",
		])
			await set(info, key, `Scrubjay Helper${kind}`);
		const suffix = kind.replace(/\W/g, "");
		await set(
			info,
			"CFBundleIdentifier",
			`${id}.helper${suffix && `.${suffix}`}`,
		);
	}

	const icons = join(
		await mkdtemp(join(tmpdir(), "scrubjay-icon-")),
		"a.iconset",
	);
	await $`mkdir ${icons}`;
	for (const size of [16, 32, 128, 256, 512])
		for (const [scale, suffix] of [
			[1, ""],
			[2, "@2x"],
		] as const)
			await $`sips -z ${size * scale} ${size * scale} ${join(project, "resources/icon.png")} --out ${join(icons, `icon_${size}x${size}${suffix}.png`)}`.quiet();
	await $`iconutil -c icns ${icons} -o ${join(resources, "scrubjay.icns")}`;
	await rm(dirname(icons), { recursive: true });

	await rm(join(resources, "default_app.asar"));
	await rm(join(resources, "electron.icns"));
	const asar = join(resources, "app.asar");
	await pack(project, asar);
	const { version } = JSON.parse(
		await readFile(join(project, "package.json"), "utf8"),
	);
	for (const [key, value] of Object.entries({
		CFBundleName: "Scrubjay",
		CFBundleDisplayName: "Scrubjay",
		CFBundleExecutable: "Scrubjay",
		CFBundleIdentifier: id,
		CFBundleIconFile: "scrubjay.icns",
		CFBundleShortVersionString: version,
		CFBundleVersion: version,
		// A menu bar app: the Dock icon comes and goes with its window.
		LSUIElement: true,
		CFBundleURLTypes: [
			{ CFBundleURLName: id, CFBundleURLSchemes: ["scrubjay"] },
		],
		ElectronAsarIntegrity: {
			"Resources/app.asar": {
				algorithm: "SHA256",
				hash: createHash("sha256")
					.update(getRawHeader(asar).headerString)
					.digest("hex"),
			},
		},
	}))
		await set(plist, key, value);

	await flipFuses(join(contents, "MacOS/Scrubjay"), {
		version: FuseVersion.V1,
		[FuseV1Options.RunAsNode]: false,
		[FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
		[FuseV1Options.EnableNodeCliInspectArguments]: false,
		[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
		[FuseV1Options.OnlyLoadAppFromAsar]: true,
	});
	// Electron's files say 1980. macOS keeps an app's old icon while its date stays the same.
	await $`touch ${app}`;
	await $`codesign --force --deep --sign - ${app}`.quiet();
	await $`codesign --verify --deep --strict ${app}`;
}

/** The disk image a release offers: the app, a way into Applications, and the licences it ships under. */
async function image(project: string, app: string) {
	const { version } = await Bun.file(join(project, "package.json")).json();
	const electron = dirname(
		createRequire(import.meta.url).resolve("electron/package.json"),
	);
	const folder = await mkdtemp(join(tmpdir(), "scrubjay-dmg-"));
	try {
		const licences = join(folder, "Licenses");
		const dmg = join(dirname(app), `Scrubjay-${version}-arm64.dmg`);
		await $`mkdir ${licences} && ditto ${app} ${join(folder, "Scrubjay.app")} && ln -s /Applications ${join(folder, "Applications")}`;
		await cp(join(project, "../../LICENSE"), join(licences, "Scrubjay.txt"));
		await cp(join(electron, "dist/LICENSE"), join(licences, "Electron.txt"));
		await cp(
			join(electron, "dist/LICENSES.chromium.html"),
			join(licences, "Chromium.html"),
		);
		await $`hdiutil create -volname Scrubjay -srcfolder ${folder} -fs HFS+ -format UDZO -ov ${dmg}`.quiet();
		return dmg;
	} finally {
		await rm(folder, { recursive: true });
	}
}

/** `--public` builds with no project in it, whatever .env says. */
export async function release(
	args: string[],
	project: string,
	steps: {
		build: (open: boolean) => Promise<void>;
		bundle: () => Promise<void>;
	},
) {
	const open = args.includes("--public");
	if (!open) config(loadEnv("production", project, "MAIN_VITE_"));
	await steps.build(open);
	if (open) await refuseProject(project);
	await steps.bundle();
}

if (import.meta.main) {
	const project = import.meta.dirname;
	const app = join(project, "dist/Scrubjay.app");
	const args = process.argv.slice(2);
	await release(args, project, {
		build: async (open) => {
			await $`bun run build`
				.cwd(project)
				.env({ ...process.env, SCRUBJAY_PUBLIC: open ? "1" : "" });
		},
		bundle: () => bundle(project, app),
	});
	console.log(app);
	if (args.includes("--public")) console.log(await image(project, app));
}
