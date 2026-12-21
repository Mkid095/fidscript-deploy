/**
 * The SDK's own version, in one place.
 *
 * Every request the SDK makes carries it as `X-Client-Version`, so the API
 * can answer a 4xx with "the API has moved past your client" instead of
 * letting an old CLI 404 its own documented commands in silence. The API
 * compares the MAJOR of this version against its own — a client on major 1
 * talking to an API on major 2 gets the mismatch header on every 4xx.
 */

export const SDK_VERSION = '1.4.2';
