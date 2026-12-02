import { createPublicClient, http } from 'viem';
import { base } from 'viem/chains';
import { createClient } from '../../dist/index.js';
const publicClient = createPublicClient({ chain: base, transport: http('https://base-rpc.publicnode.com') });
const c = createClient({ publicClient, core: '0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' } as any);
for (const id of [19n, 31n, 44n, 46n, 1n]) {
  try {
    const s: any = await (c as any).getSpec(id);
    console.log(`#${id}`, s.status, s.text ? JSON.stringify(s.text).slice(0, 70) : '', 'markers=' + (s.markers ?? '?'));
  } catch (e: any) { console.log(`#${id} ERROR`, e.message.slice(0, 120)); }
}
const ev: any = await (c as any).getEvidence(19n);
console.log('#19 evidence', ev.status, ev.text ? ev.text.length + ' bytes' : '');
