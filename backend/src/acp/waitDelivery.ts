/**
 * acp/waitDelivery.ts — where a wait's result goes, decided in the statement
 * that closes it (5C, #1019 spec §10). Pure SQL text for externalWaits.ts, with
 * no import (route tests mock db.js). The task-deps triggers of v47 and v52
 * (db.ts) hold the text it gave when they shipped, written out: changing this
 * changes neither (#1527).
 */

/**
 * Where a result closing now goes, decided in the closing statement (spec
 * §10): an `active` project with the server not stopped leaves `delivery`
 * NULL (to deliver); the stop records it `stopped`, any other mode
 * `suppressed` — neither is ever delivered later. `projectId` / `agent`: SQL expressions of the closing row.
 */
export const WAIT_STOPPED_SQL = "EXISTS (SELECT 1 FROM automation_stop)";
export function waitDeliverySql(
	projectId: string,
	agent: string,
): { delivery: string; note: string } {
	const mode = `(SELECT p.automation FROM projects p WHERE p.project_id = ${projectId})`;
	return {
		delivery: `CASE WHEN ${WAIT_STOPPED_SQL} THEN 'stopped' WHEN ${mode} = 'active' THEN NULL ELSE 'suppressed' END`,
		note: `CASE WHEN ${mode} = 'active' AND NOT ${WAIT_STOPPED_SQL} THEN NULL
			WHEN ${WAIT_STOPPED_SQL} THEN 'automatización detenida en el servidor: no se entrega'
			WHEN ${mode} = 'observe' THEN 'modo observación: se habría entregado a @' || COALESCE(${agent}, '(nadie)')
			ELSE 'automatización apagada: no se entrega' END`,
	};
}
