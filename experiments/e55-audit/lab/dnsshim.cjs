// Lab only: a session container's name (st-<sid12>) resolves to this host, where a
// test server plays the app inside the container. Everything else resolves as usual.
const dns = require("node:dns");
const orig = dns.lookup;
dns.lookup = function (host, opts, cb) {
	if (typeof opts === "function") { cb = opts; opts = {}; }
	if (/^st-[0-9a-f-]{12}$/.test(host)) {
		if (opts && opts.all) return process.nextTick(cb, null, [{ address: "127.0.0.1", family: 4 }]);
		return process.nextTick(cb, null, "127.0.0.1", 4);
	}
	return orig.call(this, host, opts, cb);
};
