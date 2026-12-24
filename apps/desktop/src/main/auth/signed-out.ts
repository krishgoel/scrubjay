import { UserError } from "../bridge.ts";

/** There is no session to act for: none, one being signed out, or one that ended. */
export class SignedOut extends UserError {
	constructor() {
		super("You're signed out. Sign in again.");
		this.name = "SignedOut";
	}
}
