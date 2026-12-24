import { approvalLink } from "./link.js";

const show = (id) => {
	document.getElementById(id).hidden = false;
};

// A meta tag cannot forbid framing, so a framed page offers no button.
const link = window.top === window.self ? approvalLink(location.search) : null;

if (link) {
	show("request");
	document.getElementById("open").addEventListener("click", () => {
		location.href = link;
		show("missing");
	});
} else show("invalid");
