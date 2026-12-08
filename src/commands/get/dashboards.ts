import { buildCommand } from '@stricli/core';
import { printJson, type HactlContext } from '../../context.ts';
import {
  findDashboard,
  listDashboards,
  readDashboardBody,
  redactDashboardBody
} from '../../dashboards.ts';
import { withHa } from '../../ha.ts';
import { redactData } from '../../redact.ts';
import { compact } from '../../resources.ts';
import { checkListFlags, listFlags, type ListFlags } from './read.ts';

export const dashboardsCommand = buildCommand<ListFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List named dashboards, or show one dashboard body',
    fullDescription: `List named dashboards, or show one dashboard body

Without a URL path, prints a JSON array of named dashboards from Home Assistant's
dashboard list sorted by "id" (the URL path): { "id", "title", "mode" }, where
"mode" is "storage" or "yaml", or [] if there are no named dashboards. SSH is not
needed, and reads do not require an admin token.

--limit caps the sorted list; --count prints {"count": n} instead. Neither can be
used with a URL path, and they cannot be combined.

With a URL path, resolves that exact path in Home Assistant's dashboard list first
and fails with not_found if it is absent. The default dashboard is not in that list
and is never targeted by this command. For a listed dashboard, prints
{ "id", "title", "mode", "hash", "config" }, where "hash" is the SHA-256 of the
raw body's canonical JSON (recursively sorted keys) and "config" is the redacted
body (a mapping, or a raw string if HA stored one). If HA confirms a storage
dashboard has no saved body ("No config found."), prints
{ "id", "title", "mode", "bodyAbsent": true } instead of failing with not_found.
Any other read error fails rather than reporting absence.

In Home Assistant's recovery mode, reading a dashboard body fails with ha_error
because HA hides stored bodies there. YAML-mode dashboards are readable here but
cannot be edited with \`hactl apply dashboard\`.

Pass "hash" as --if-hash <sha256> (or pass --if-absent when "bodyAbsent" is true)
to \`hactl apply dashboard <url-path>\`. Only reads from Home Assistant.

Credentials are printed as REDACTED; a secret without a recognizable name or shape
cannot be caught. Review the output before sharing it.

Replace the example URL path with one from your instance.

  hactl get dashboards
  hactl get dashboards --limit 5
  hactl get dashboards energy-overview`
  },
  parameters: {
    flags: { ...listFlags },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Dashboard URL path from `hactl get dashboards`',
          placeholder: 'url-path',
          parse: String,
          optional: true
        }
      ]
    }
  },
  async func(this: HactlContext, flags, urlPath) {
    checkListFlags(flags, urlPath);
    await withHa(this, async ({ session, token }) => {
      const value = await (async () => {
        if (urlPath === undefined) {
          const dashboards = await listDashboards(session, token);
          if (flags.count === true) {
            return { count: dashboards.length };
          }
          return flags.limit === undefined ? dashboards : dashboards.slice(0, flags.limit);
        }
        const dashboard = await findDashboard(session, token, urlPath);
        const body = await readDashboardBody(session, token, dashboard);
        if (body.absent) {
          return compact({
            id: dashboard.id,
            title: dashboard.title,
            mode: dashboard.mode,
            bodyAbsent: true
          });
        }
        return compact({
          id: dashboard.id,
          title: dashboard.title,
          mode: dashboard.mode,
          hash: body.hash,
          config: redactDashboardBody(body.body, token)
        });
      })();
      printJson(this, redactData(value, token));
    });
  }
});
