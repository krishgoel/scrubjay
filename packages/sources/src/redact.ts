/**
 * Removes known key and token formats from coding-session text. It cannot
 * recognise a secret with no fixed shape, such as a bare password.
 *
 * The text is untrusted, so every pattern starts at a literal or a word edge
 * and none can backtrack quadratically.
 */
const KEYS = [
	// Keys with a fixed prefix.
	/sk-(?:ant|proj|svcacct|service|None|admin|or-v1)-[\w-]{20,}/,
	// A bare `sk-` also starts CSS class names, so ask for hex or mixed case.
	/sk-[a-f0-9]{32,}/,
	/sk-(?=[a-z\d]*[A-Z])(?=[A-Za-z]*\d)[A-Za-z\d]{20,}/,
	/(?:sk|rk)_(?:live|test)_[A-Za-z\d]{16,}/,
	/whsec_[A-Za-z\d+/=]{24,}/,
	/gh[pousr]_[A-Za-z\d]{30,}/,
	/github_pat_\w{40,}/,
	/glpat-[\w-]{20,}/,
	/(?:AKIA|ASIA)[A-Z\d]{16}/,
	/AIza[\w-]{35}/,
	/ya29\.[\w-]{30,}/,
	/GOCSPX-[\w-]{20,}/,
	/xox[abeoprs]-[A-Za-z\d-]{10,}/,
	/xapp-[A-Za-z\d-]{20,}/,
	/sbp_(?:oauth_)?[a-f\d]{40}/,
	/sb_secret_[\w-]{20,}/,
	/npm_[A-Za-z\d]{36}/,
	/hf_[A-Za-z\d]{30,}/,
	/xai-[A-Za-z\d]{40,}/,
	/gsk_[A-Za-z\d]{40,}/,
	/SG\.[\w-]{22}\.[\w-]{43}/,
	/lin_api_[A-Za-z\d]{32,}/,
	/ntn_[A-Za-z\d]{40,}/,
	/re_[A-Za-z\d]{8}_[A-Za-z\d]{24}/,
	/r8_[A-Za-z\d]{37}/,
	/pplx-[A-Za-z\d]{40,}/,
	/dop_v1_[a-f\d]{64}/,
	/shp(?:at|ca|pa|ss)_[a-fA-F\d]{32}/,
	/pypi-AgE[\w-]{50,}/,
	/gl(?:dt|rt|ptt|cbt|ft|imt|agent|soat|oas)-[\w-]{20,}/,
	/vc[pciark]_[A-Za-z\d]{24,}/,
	/cf(?:k|ut|at|ast)_[A-Za-z\d]{40,}/,
	/nf[pcoub]_[A-Za-z\d]{30,}/,
	/dckr_(?:pat|oat)_[\w-]{20,}/,
	/dapi[a-f\d]{32}/,
	/sntry[su]_[\w+/=-]{40,}/,
	/gl(?:sa|c)_[\w+/=-]{30,}/,
	/figd_[\w-]{30,}/,
	/ATATT[\w=-]{50,}/,
	/dp\.(?:pt|st|ct|sa|scim|audit)\.[\w.-]{30,}/,
	/pscale_(?:tkn|pw|oauth)_[\w.-]{30,}/,
	// Telegram bot tokens.
	/\d{8,10}:AA[\w-]{33}/,
];

// A key does not start mid-word. `%3D`, `\n`, `\u003d` and a terminal colour
// code end in a letter or digit but still end what came before.
const key = new RegExp(
	`(?:(?<![A-Za-z\\d])|(?<=%[\\dA-Fa-f]{2}|\\\\[nrt]|\\\\u[\\dA-Fa-f]{4}|\\[[\\d;]{0,12}m))(?:${KEYS.map((k) => k.source).join("|")})`,
	"g",
);

const BEGIN = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/.source;
const END = /-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/.source;
/**
 * What can sit between the lines of a key: breaks (real or escaped, however
 * deeply), quoting marks, concatenation and line numbers.
 */
const FILL = /\\{1,4}[rn]|\s|[>"'`+,|]|\d{1,6}(?:\t|[:|→])/.source;
// It runs to the end of its line, so labels on one line cannot be re-split.
const HEADER =
	/(?:Proc-Type|DEK-Info|Version|Comment):[^\r\n\\]{0,200}(?=[\r\n\\]|$)/
		.source;
/** Only with key material after it, so that naming the header is harmless. */
const KEY_START = `${BEGIN}(?=(?:${FILL}|${HEADER})*[A-Za-z\\d+/=]{16})`;

/** The name a value is assigned to, up to where the value starts. */
const ASSIGNED =
	/((?:key|token|secret|password|passwd|pwd|signature|sig)["'`\\]{0,8}[ \t]{0,3}[:=][ \t]{0,3}["'`\\]{0,8})/
		.source;

/**
 * Words joined by `-`, `_`, `.` or `/`, such as a property read, a slug or a
 * path. A random token mixes its letters and digits and does not fit.
 */
const WORDS =
	/^[~./]*(?:[A-Za-z]+\d{0,4}|\d{1,4})(?:[-_./]+(?:[A-Za-z]+\d{0,4}|\d{1,4}))+$/;

/**
 * A JSON web token. The rest of it is optional so that a match always takes the
 * whole run: failing there would rescan the run from every `eyJ` inside it.
 */
const JWT = /eyJ[\w-]{8,}(\.eyJ[\w-]{4,}\.[\w-]{10,})?/g;

type Rule = [RegExp, (match: string, ...groups: string[]) => string];
const remove = () => "[removed]";
const keepFirst = (_match: string, first = "") => `${first}[removed]`;

const RULES: Rule[] = [
	// A whole block, whatever its lines are wrapped in.
	[new RegExp(`${KEY_START}[\\s\\S]{0,20000}?${END}`, "g"), remove],
	// One with no end takes only long runs, so the prose after it stays.
	[
		new RegExp(`${KEY_START}(?:${FILL}|${HEADER}|[A-Za-z\\d+/=]{16,})*`, "g"),
		remove,
	],
	[JWT, (run, tail) => (tail ? "[removed]" : run)],
	[key, remove],
	[
		/(hooks\.slack\.com\/services\/|discord(?:app)?\.com\/api\/webhooks\/\d{1,30}\/|\/bot(?=\d{8,10}:))[\w/:-]{20,}/g,
		keepFirst,
	],
	// The digit keeps prose such as "Bearer authentication-scheme".
	[
		/\b(bearer[ \t]+)(?=[A-Za-z._~+/=|-]{0,200}\d)([\w.~+/=|-]{16,})/gi,
		(match, before, token = "") =>
			WORDS.test(token) ? match : `${before}[removed]`,
	],
	[
		/(authorization["'\\]{0,8}[ \t]*[:=][ \t]*["'\\]{0,8}basic[ \t]+)([A-Za-z\d+/=]{8,})/gi,
		// One plain word is prose: "Basic authentication".
		(match, before, value = "") =>
			/^[A-Za-z][a-z]*$/.test(value) ? match : `${before}[removed]`,
	],
	// The password in `scheme://user:password@host`. A port is not one, and
	// `${VAR}`, `$VAR`, `<...>` and `***` are placeholders. A password may
	// hold `@` or `/`, though not reliably both.
	[
		/(:\/\/[^\s/:'"`]{0,200}:)(?!\d{1,5}[/?#)\],>|]|(?:\$\{[^}\s]{0,100}\}|\$[A-Z_]{1,100}|<[^>\s]{0,100}>|\*{1,100})@)(?:[^\s/'"`]{1,200}|[^\s'"`@]{1,200})@/g,
		(_match, before) => `${before}[removed]@`,
	],
	// Any long value with a digit, assigned to a name that says it is secret.
	[
		new RegExp(`${ASSIGNED}([\\w+/=~.-]{15,}[\\w+/=~-])`, "gi"),
		(match, before, value = "", ...rest: unknown[]) => {
			const [offset, text] = rest as unknown as [number, string];
			const quoted = /["'`]$/.test(before);
			// Quoted under a secret's name, it is a value whatever it looks like.
			const secret = /^(?:secret|password|passwd|pwd)/i.test(before);
			// Otherwise words are not a token, and unquoted a call or index is code.
			const code =
				(WORDS.test(value) && !(quoted && secret)) ||
				(!quoted && /[([]/.test(text.charAt(offset + match.length)));
			return code || !/\d/.test(value) ? match : `${before}[removed]`;
		},
	],
];

export const redact = (text: string): string =>
	RULES.reduce((out, [pattern, to]) => out.replace(pattern, to), text);
