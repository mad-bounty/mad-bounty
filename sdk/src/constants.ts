import type { Address } from 'viem';

/**
 * MADBountyCoreV2 on Base mainnet (8453). Empty = no v2 core on mainnet: the SDK then never posts to v2
 * there and dual-core clients use v1 only. Deliberately an empty string, not the zero address, so nothing
 * can route a post into 0x0.
 */
export const MADB_CORE_V2_MAINNET: Address | '' = '0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b';
