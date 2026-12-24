// biome-ignore-all lint/suspicious/noTemplateCurlyInString: samples are code
import { describe, expect, test } from "bun:test";
import { redact } from "./redact.ts";

// Fake keys, assembled here so secret scanners do not flag the file.
const run = (length: number) => "Ab3".repeat(length).slice(0, length);
const jwt = `eyJ${run(20)}.eyJ${run(30)}.${run(43)}`;
const pem = (kind: string) => `-----BEGIN ${kind}PRIVATE KEY-----`;

const secrets: [name: string, secret: string][] = [
	["Anthropic", `sk-ant-api03-${run(60)}_-${run(20)}`],
	["OpenAI project", `sk-proj-${run(48)}`],
	["OpenAI legacy", `sk-${run(48)}`],
	["OpenRouter", `sk-or-v1-${"0a1b".repeat(16)}`],
	["plain hex sk", `sk-${"0a1b".repeat(8)}`],
	["GitHub classic", `ghp_${run(36)}`],
	["GitHub fine-grained", `github_pat_${run(22)}_${run(59)}`],
	["GitLab", `glpat-${run(20)}`],
	["AWS access key id", `AKIA${"A1B2".repeat(4)}`],
	["Google API", `AIza${run(35)}`],
	["Google OAuth", `ya29.${run(60)}`],
	["Google client secret", `GOCSPX-${run(28)}`],
	["Slack", `xoxb-${"123456789012-".repeat(2)}${run(24)}`],
	[
		"Slack webhook",
		`hooks.slack.com/services/T${run(9)}/B${run(9)}/${run(24)}`,
	],
	["Stripe", `sk_live_${run(24)}`],
	["Stripe webhook", `whsec_${run(32)}`],
	["Supabase secret", `sb_secret_${run(32)}`],
	["Supabase access", `sbp_${"0a1b".repeat(10)}`],
	["npm", `npm_${run(36)}`],
	["Hugging Face", `hf_${run(34)}`],
	["xAI", `xai-${run(80)}`],
	["Groq", `gsk_${run(52)}`],
	["SendGrid", `SG.${run(22)}.${run(43)}`],
	["JWT", jwt],
	["OpenAI service", `sk-service-acct-${run(48)}`],
	["Linear", `lin_api_${run(40)}`],
	["Notion", `ntn_${run(46)}`],
	["Resend", `re_${run(8)}_${run(24)}`],
	["Replicate", `r8_${run(37)}`],
	["Perplexity", `pplx-${run(48)}`],
	["DigitalOcean", `dop_v1_${"0a1b".repeat(16)}`],
	["Shopify", `shpat_${"0a1b".repeat(8)}`],
	["PyPI", `pypi-AgE${run(80)}`],
	["Supabase OAuth", `sbp_oauth_${"0a1b".repeat(10)}`],
	["Telegram bot", `123456789:AA${run(33)}`],
	["AWS temporary", `ASIA${"A1B2".repeat(4)}`],
	["Stripe restricted", `rk_test_${run(24)}`],
	["GitHub OAuth", `gho_${run(36)}`],
	["GitHub server", `ghs_${run(36)}`],
	["Slack app", `xapp-1-${run(30)}`],
	["Slack user", `xoxp-${run(30)}`],
	["GitLab deploy", `gldt-${run(20)}`],
	["GitLab runner", `glrt-${run(20)}`],
	["Vercel", `vcp_${run(56)}`],
	["Cloudflare user", `cfut_${run(48)}`],
	["Cloudflare account", `cfat_${run(48)}`],
	["Netlify", `nfp_${run(36)}`],
	["Docker", `dckr_pat_${run(27)}`],
	["Databricks", `dapi${"0a1b".repeat(8)}`],
	["Sentry", `sntrys_${run(80)}`],
	["Grafana", `glsa_${run(32)}_${"0a1b".repeat(2)}`],
	["Figma", `figd_${run(40)}`],
	["Atlassian", `ATATT3${run(180)}`],
	["Doppler", `dp.pt.${run(43)}`],
	["PlanetScale", `pscale_tkn_${run(43)}`],
	["Discord webhook", `discord.com/api/webhooks/123456789012345678/${run(68)}`],
];

describe("secrets are removed", () => {
	test.each(secrets)("%s key", (_name, secret) => {
		for (const [before, after] of [
			["use ", " now"],
			['KEY="', '"'],
			['{"out":"line\\n', '\\n"}'],
			["\x1b[32m", "\x1b[0m"],
			["?token%3D", "&a=1"],
			["_", " "],
			["key-", " "],
			["KEY\\u003d", " "],
		]) {
			const out = redact(`${before}${secret}${after}`);
			expect(out).not.toContain(secret.slice(-16));
			expect(out).toStartWith(before as string);
			expect(out).toEndWith(after as string);
		}
	});

	test.each([
		["a block", `${pem("RSA ")}\n${run(200)}\n-----END RSA PRIVATE KEY-----`],
		[
			"an OpenSSH block",
			`${pem("OPENSSH ")}\n${run(90)}\n-----END OPENSSH PRIVATE KEY-----`,
		],
		["a cut-off block", `${pem("")}\n${run(200)}`],
		[
			"a JSON-escaped block",
			`${pem("")}\\n${run(64)}\\n-----END PRIVATE KEY-----`,
		],
	])("a private key: %s", (_name, key) => {
		expect(redact(`key:\n${key}`)).not.toContain(run(40));
	});

	test.each([
		[`Authorization: Bearer ${run(40)}`, run(40)],
		[`-H "authorization: bearer ${run(24)}.${run(24)}"`, run(24)],
		[`Authorization: Basic ${run(32)}==`, run(32)],
		["postgres://admin:hunter2pass@db.example.com:5432/app", "hunter2pass"],
		["redis://:s3cretpw@127.0.0.1:6379", "s3cretpw"],
		["https://bot:p@ss:w0rd@example.com/repo.git", "w0rd"],
		["postgres://admin:Zx9/kQ2+abc@db.example.com/app", "kQ2+abc"],
		["smtp://sam@example.com:hunter2pass@smtp.example.com:587", "hunter2"],
		["postgres://admin:$uperS3cret@db.example.com/app", "uperS3cret"],
		[`Bearer 12|${run(40)}`, run(40)],
		[`https://api.telegram.org/bot123456789:AA${run(33)}/sendMessage`, run(33)],
		[`{\\"Authorization\\":\\"Basic ${run(32)}==\\"}`, run(32)],
		[
			`${pem("RSA ")}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES,${"0A".repeat(8)}\n\n${run(64)}`,
			run(40),
		],
	])("in %s", (text, secret) => {
		expect(redact(text)).not.toContain(secret);
	});
});

test.each([
	"const task = 'risk-assessment-for-the-quarterly-planning-review';",
	'<div class="sk-circle-fading-dot-wrapper-animation-delay-12">',
	"import { sk_live_mode } from './stripe';",
	"Use Bearer authentication-scheme headers. Bearer ${token}",
	"headers.set('Authorization', `Bearer ${session.accessToken}`)",
	"postgres://user:${DB_PASSWORD}@localhost:5432/app",
	"postgres://user:<password>@localhost/app",
	"git@github.com:owner/repo.git and https://example.com:8080/a@b",
	"https://cdn.example.com/npm/pkg@1.2.3/index.js",
	"const commit = 'da39a3ee5e6b4b0d3255bfef95601890afd80709';",
	"eyJ is how base64 JSON starts; see header.payload.signature",
	"if (a < b && sk > 0) { return `${sk}-${pk}`; }",
	"-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----",
	`Why does grep for '${pem("RSA ")}' fail?\nAlso fix the lid.`,
	`if s.startswith("${pem("")}"):\n    return load(s)`,
	"http://localhost:3000?email=sam@example.com",
	"http://localhost:5173#@vite",
	"<http://localhost:5173>|<@U1>",
	"[app](http://localhost:3000)[@sam](u)",
	"http://localhost:3000/users/@sam",
	"see https://a.example.com/x and mail sam@example.com",
])("ordinary code is left alone: %s", (code) => {
	expect(redact(code)).toBe(code);
});

test("hostile text cannot stall it", () => {
	const hostile = [
		"a.".repeat(200_000),
		"://".repeat(100_000),
		`://${":".repeat(200_000)}`,
		"eyJ".repeat(100_000),
		"eyJaaaaaaaaaa.".repeat(20_000),
		"eyJ_".repeat(100_000),
		"eyJaaaaaaaa-".repeat(40_000),
		"-----BEGIN ".repeat(30_000),
		"Bearer ".repeat(50_000),
		"sk-".repeat(100_000),
	];
	const start = performance.now();
	for (const text of hostile) redact(text);
	expect(performance.now() - start).toBeLessThan(2000);
});

const hex = "0a1b9f3e".repeat(4);

test.each([
	`CLIENT_SECRET=${hex}`,
	`{\\"client_secret\\": \\"${hex}\\"}`,
	`{\\\\\\"APP_SECRET\\\\\\":\\\\\\"${hex}\\\\\\"}`,
	`api_key: '${hex}'`,
	`"accessToken": "${hex}"`,
	`DB_PASSWORD=${hex}`,
	`passwd = ${hex}`,
	`?sv=2024&sig=${hex}&x=1`,
	`X-Amz-Signature=${hex}`,
])("a value assigned to a secret's name is removed: %s", (text) => {
	expect(redact(text)).not.toContain(hex);
	expect(redact(text)).toContain("[removed]");
});

const body = run(64);
const begin = pem("RSA ");
const end = "-----END RSA PRIVATE KEY-----";

test.each([
	["doubly escaped", [begin, body, body, end].join("\\\\n")],
	["quoted", [begin, body, body, end].map((l) => `> ${l}`).join("\n")],
	[
		"numbered",
		[begin, body, body, end].map((l, i) => `${i + 1}\t${l}`).join("\n"),
	],
	["in a diff", [begin, body, body, end].map((l) => `+${l}`).join("\n")],
	["concatenated", `"${begin}\\n" +\n"${body}\\n" +\n"${body}\\n${end}"`],
	["quoted and cut off", `> ${begin}\n> ${body}\n> ${body}`],
	[
		"a PGP block with a header",
		`${pem("").replace("KEY", "KEY BLOCK")}\nVersion: GnuPG v2\n\n${body}`,
	],
])("a private key that is %s", (_name, key) => {
	expect(redact(key)).not.toContain(run(30));
});

test("a key with no end line does not take the prose after it", () => {
	const prose = "Why does this fail? Please check the rest of the plan";
	expect(redact(`${begin}\n${body}\n${prose}`)).toBe(`[removed]${prose}`);
});

test.each([
	"Authorization: Basic authentication is used",
	"Use bearer authentication/authorization.headers here",
	"postgres://user:***@localhost/app",
	"authorization: basic understanding",
	"the bearer party-2024-registration-form is ready",
	"monkey = bananas; the token: string field; a password: correct-horse",
	"const sortKey = response.data.items2.length;",
	"cacheKey: buildCacheKeyForUser2(user)",
	"token = settings.integrations2.primary",
])("ordinary text is left alone: %s", (text) => {
	expect(redact(text)).toBe(text);
});

test("assignments and keys cannot stall it", () => {
	const hostile = [
		"key=1".repeat(100_000),
		"token".repeat(100_000),
		`secret=${"a1.".repeat(100_000)}`,
		`${pem("")}\n${run(64)}\n`.repeat(3_000),
		`${pem("")}${"> ".repeat(100_000)}`,
		"bearer a-1-".repeat(30_000),
		`${pem("")}${"Version:".repeat(100_000)}`,
	];
	const start = performance.now();
	for (const text of hostile) redact(text);
	expect(performance.now() - start).toBeLessThan(2000);
});

// Quoted, it is a value however much it looks like code.
const dotted = ["CorrectHorse2", "BatteryStaple3"].join(".");
test.each([
	`DB_PASSWORD="${dotted}"`,
	`{\\"password\\": \\"${dotted}\\"}`,
	`secret: '${dotted}'`,
])("a quoted dotted password: %s", (text) => {
	expect(redact(text)).not.toContain("BatteryStaple");
});

test.each([
	["a dotted vault token", `VAULT_TOKEN=hvs.${run(90)}`, run(90)],
	[
		"a Discord bot token",
		`DISCORD_TOKEN=MT${run(22)}.G${run(5)}.${run(38)}`,
		run(38),
	],
])("unquoted, %s is not taken for code", (_name, text, part) => {
	expect(redact(text)).not.toContain(part);
});

test.each([
	"primary key: customer_id_2_composite_index",
	"S3 key: exports/2026/03/report.csv",
	'<li key="section-2024-intro-heading">',
	"token: ./config/env2/local.settings",
	// No digit: a long plain name, not a token.
	"CLIENT_SECRET=ApplicationSettingsProviderFactory",
	'password: "ApplicationSettingsProviderFactory"',
])("words joined together are left alone: %s", (text) => {
	expect(redact(text)).toBe(text);
});

test("long runs of words cannot stall it", () => {
	const hostile = ["a1-", "a.", "1/", "./", "a1_b"].map(
		(unit) => `key=${unit.repeat(100_000)}+ bearer ${unit.repeat(100_000)}1+`,
	);
	const start = performance.now();
	for (const text of hostile) redact(text);
	expect(performance.now() - start).toBeLessThan(2000);
});
