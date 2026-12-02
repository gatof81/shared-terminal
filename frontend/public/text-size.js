// «Tamaño del texto» applied before the first paint (#896): a classic,
// render-blocking script of the same origin (the CSP's script-src 'self'),
// so a «Grande» device never shows a frame in «Normal». textSize.ts owns the
// choice and keeps this map in step.
try {
	var pct = { large: "112.5%", xlarge: "125%" }[localStorage.getItem("st:text-size")];
	if (pct) document.documentElement.style.fontSize = pct;
} catch (e) {
	/* no storage: Normal */
}
