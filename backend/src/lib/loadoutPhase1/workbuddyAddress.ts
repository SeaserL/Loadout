// SPDX-License-Identifier: Apache-2.0
import { getDbInstance } from "../db/core";

// Run before the gateway serves requests, so no request can use a relay address from an old run.
export function syncWorkBuddyAddress() {
  const port = process.env.LOADOUT_WORKBUDDY_RELAY_PORT;
  if (port === undefined) return;
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw Error("INVALID_WORKBUDDY_RELAY_PORT");

  // Port zero cannot belong to a listener. Park an unavailable relay there without changing
  // account activation or leaving the bridge key pointed at a former (possibly reused) port.
  const url = `http://127.0.0.1:${port}/v1`;
  const db = getDbInstance();
  const managed = "name = 'workbuddy' AND prefix = 'fusion-workbuddy' AND type = 'openai-compatible'";
  db.transaction(() => {
    db.prepare(`
      UPDATE provider_nodes SET base_url = ? WHERE ${managed} AND base_url IS NOT ?
    `).run(url, url);
    db.prepare(`
      UPDATE provider_connections
      SET provider_specific_data = json_set(
        CASE WHEN json_valid(provider_specific_data) THEN provider_specific_data ELSE '{}' END,
        '$.baseUrl', ?
      )
      WHERE provider IN (SELECT id FROM provider_nodes WHERE ${managed})
        AND CASE WHEN json_valid(provider_specific_data)
          THEN json_extract(provider_specific_data, '$.baseUrl') END IS NOT ?
    `).run(url, url);
  })();
}
