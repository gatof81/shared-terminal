// localStorage throws a SecurityError on access when the browser blocks site
// storage (Safari with «block all cookies», some embedded views). A read at
// module load that throws leaves main.ts half-evaluated and the screen blank,
// so a preference read falls back to "nothing stored" and a write is dropped.
export function readStored(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

export function writeStored(key: string, value: string): void {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Blocked storage: the preference lasts until the page reloads.
	}
}
