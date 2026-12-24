import { UserError } from "../bridge.ts";

// Stands in until sign-in brings its own file here, which replaces this one.
export class SignedOut extends UserError {
	constructor(message = "Sign in to Scrubjay first.") {
		super(message);
	}
}
