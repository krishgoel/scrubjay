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

/** A build anyone may download carries nobody's project. Says which file does. */
function leaks(text: string) {
	const found = text.match(
		/[a-z0-9-]+\.supabase\.co\b|sb_publishable_[A-Za-z0-9_-]*/gi,
	);
	return !!found?.some((value) => !EXAMPLES.has(value));
}

export async function pack(project: string, asar: string, open = false) {
	const stage = await mkdtemp(join(tmpdir(), "scrubjay-stage-"));
	for (const folder of ["out", "resources"])
		for (const entry of await readdir(join(project, folder), {
			recursive: true,
			withFileTypes: true,
		})) {
			const from = join(entry.parentPath, entry.name);
			const path = relative(project, from);
			if (!entry.isFile() || !PACKED.test(path)) continue;
			// The path only: the value is what mustn't be shown.
			if (open && leaks(await readFile(from, "utf8")))
				throw new Error(`${path} has a project's address or key in it.`);
			await cp(from, join(stage, path));
		}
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
	{ id = BUNDLE_ID, open = false } = {},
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
	await pack(project, asar, open);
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
	await $`codesign --force --deep --sign - ${app}`.quiet();
	await $`codesign --verify --deep --strict ${app}`;
}

if (import.meta.main) {
	const project = import.meta.dirname;
	// `--public` builds with no project in it, whatever .env says.
	const open = process.argv.includes("--public");
	if (!open) config(loadEnv("production", project, "MAIN_VITE_"));
	await $`bun run build`
		.cwd(project)
		.env({ ...process.env, SCRUBJAY_PUBLIC: open ? "1" : "" });
	const app = join(project, "dist/Scrubjay.app");
	await bundle(project, app, { open });
	console.log(app);
}
