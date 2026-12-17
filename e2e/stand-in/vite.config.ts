// The normal site, with JoyID swapped for a stand-in that signs by itself. For the `connect` test only, never deployed.
import { fileURLToPath } from 'node:url';
import type { UserConfig } from 'vite';
import site from '../../web/vite.config.ts';

const base = site as UserConfig;
export default { ...base, resolve: { alias: { ...base.resolve!.alias, '@ckb-ccc/joy-id': fileURLToPath(new URL('./joyid.ts', import.meta.url)) } } };
