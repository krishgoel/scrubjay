// Supabase Auth makes these ids from 32 characters of lowercase base32. The whole query string must be that
// one parameter, so nothing else can ride along into the app.
const REQUEST = /^\?authorization_id=([a-z2-7]{32})$/;

/** The link that hands this request to the app, or null if the address is not one we were sent. */
export function approvalLink(search) {
	const id = REQUEST.exec(search)?.[1];
	return id ? `scrubjay://oauth/approve?authorization_id=${id}` : null;
}
