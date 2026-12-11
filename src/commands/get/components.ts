import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../../active.ts';
import {
  componentApplyAdapter,
  componentScope,
  listComponentDomains,
  remoteManifest,
  type PresentManifest
} from '../../components.ts';
import { printJson, type HactlContext } from '../../context.ts';
import { NotFoundError } from '../../errors.ts';
import { checkListFlags, listFlags, type ListFlags } from './read.ts';

const filesOf = (manifest: PresentManifest) =>
  manifest.files.map((file) => ({ path: file.path, sha256: file.sha256 }));

export const componentsCommand = buildCommand<ListFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List installed custom components, or show the file manifest of one',
    fullDescription: `List installed custom components, or show the file manifest of one

Without a domain, prints a JSON array sorted by "id" of the domain directories
under custom_components on the instance, or [] if none exist. With a domain,
prints { "id", "hash", "files" }: "files" is the sorted manifest of
{ "path", "sha256" } entries, ignoring __pycache__ folders and *.pyc files, and
"hash" the SHA-256 of it — the value "verified" hashes in \`hactl apply
component\`. An absent domain fails with not_found.

Both reads need the context's SSH route: a context without ssh fails with
ssh_not_configured. --limit caps the list. --count prints {"count": n}. Neither
works with a domain, and they cannot be combined.

  hactl get components
  hactl get components my_integration`
  },
  parameters: {
    flags: { ...listFlags },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Component domain under custom_components',
          placeholder: 'domain',
          parse: String,
          optional: true
        }
      ]
    }
  },
  async func(this: HactlContext, flags, domain) {
    checkListFlags(flags, domain);
    if (domain !== undefined) {
      componentApplyAdapter.checkId(domain);
    }
    const active = await resolveActiveContext(this);
    const scope = componentScope(active.context);
    if (domain === undefined) {
      const domains = (await listComponentDomains(this.ssh, scope)).map((id) => ({ id }));
      if (flags.count === true) {
        printJson(this, { count: domains.length });
        return;
      }
      printJson(this, flags.limit === undefined ? domains : domains.slice(0, flags.limit));
      return;
    }
    const manifest = await remoteManifest(this.ssh, scope, domain);
    if (manifest.absent) {
      throw new NotFoundError(`component "${domain}" is not installed`);
    }
    printJson(this, { id: domain, hash: manifest.hash, files: filesOf(manifest) });
  }
});
