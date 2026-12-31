import { DatabaseSync } from "node:sqlite";
const d = new DatabaseSync(process.argv[2], { readOnly: true });
const objs = d.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
const out = [];
for (const o of objs) {
	out.push(`${o.type} ${o.name} :: ${String(o.sql ?? "").replace(/\s+/g, " ")}`);
	if (o.type === "table") for (const c of d.prepare(`PRAGMA table_xinfo("${o.name}")`).all()) out.push(`  col ${o.name}.${c.name} ${c.type} notnull=${c.notnull} dflt=${c.dflt_value} pk=${c.pk} hidden=${c.hidden}`);
}
const v = d.prepare("PRAGMA user_version").all()[0];
let ledger = [];
try { ledger = d.prepare("SELECT * FROM schema_migrations ORDER BY 1").all(); } catch (e) { ledger = String(e.message); }
console.log(out.join("\n"));
console.error(JSON.stringify({ user_version: v, ledgerTail: Array.isArray(ledger) ? ledger.slice(-4) : ledger, ledgerN: Array.isArray(ledger) ? ledger.length : null }));
