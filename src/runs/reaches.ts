// Whether a provider can be reached at all, which tells a lost connection from a provider that fails.

/** How long a connection may take, which behind a slow network takes seconds and without one often never ends. */
const REACH_TIMEOUT_MS = 8000;

/**
 * Whether something answers at an address, whatever it says, over the path the model's requests take, as through a
 * proxy. A network's sign-in page is no answer, since it cannot speak for the provider's certificate.
 */
export async function reaches(address: string, timeoutMs = REACH_TIMEOUT_MS): Promise<boolean> {
	try {
		const response = await fetch(address, {
			method: "HEAD",
			redirect: "manual",
			signal: AbortSignal.timeout(timeoutMs),
		});
		await response.body?.cancel();
		return true;
	} catch {
		return false;
	}
}
