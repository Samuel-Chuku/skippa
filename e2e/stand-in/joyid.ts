// Replaces JoyID in the stand-in build only. It signs with a testnet key the test puts in local storage.
import { ccc } from '@ckb-ccc/core';
class CkbSigner extends ccc.SignerCkbPrivateKey {
  constructor(client: ccc.Client) { super(client, (localStorage.getItem('stand-in.key') ?? '0x' + '11'.repeat(32)) as `0x${string}`); }
  async connect() { localStorage.setItem('stand-in.on', '1'); }
  async isConnected() { return localStorage.getItem('stand-in.on') !== null; }
  async disconnect() { localStorage.removeItem('stand-in.on'); }
}
export const JoyId = { CkbSigner };
