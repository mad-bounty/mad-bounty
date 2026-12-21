import { encodeFunctionData, stringToHex, type Hex } from 'viem';
import { coreV2Abi } from './abiV2';
import { evidenceHashOf } from './writes';

export function deliveryData(id: bigint, input: string): Hex {
  const publish = input.startsWith('public:');
  if (!publish && !input.startsWith('external:')) throw Error('Confirm delivery mode');
  const raw = input.slice(publish ? 7 : 9);
  if (!raw.trim()) throw Error('Missing evidence');
  if (publish) {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !Object.keys(obj).length ||
        ('id' in obj && String(obj.id) !== String(id)) || new TextEncoder().encode(raw).length > 16384)
      throw Error('Provide public JSON for this bounty (max 16384 bytes)');
  }
  const base = encodeFunctionData({abi: coreV2Abi, functionName: 'submit', args: [id, evidenceHashOf(raw)]});
  return publish ? `${base}${stringToHex('MADBEVID1' + raw).slice(2)}` : base;
}
