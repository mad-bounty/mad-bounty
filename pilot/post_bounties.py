#!/usr/bin/env python3
"""
MAD Bounty v2 pilot poster.
Posts all 22 bounties from pilot_board.json to Base mainnet.

Verifier config per type:
  OnchainCheck: verifierInit = abi.encode(MADFactChecker, ping_calldata, expected_hash, checkWindow)
  HashReveal:   verifierInit = abi.encode(commitment, revealWindow)
  Panel:        verifierInit = abi.encode([judgeBot], 1, [], 0)

claimAuthorizer = 0xe56367955919b120FaCBe5dC94EE62D2D1764E88
"""
import json, os, time, sys
from cryptography.fernet import Fernet
from eth_account import Account
from eth_hash.auto import keccak
from web3 import Web3
from web3.middleware import ExtraDataToPOAMiddleware

KEY_DIR   = os.path.expanduser("~/.mad-bounty")
PILOT_DIR = os.path.dirname(os.path.abspath(__file__))
BOARD     = os.path.join(PILOT_DIR, "pilot_board_v2.json")
TRACKER   = os.path.join(PILOT_DIR, "tracker.json")

RPC         = "https://base.drpc.org"
CHAIN_ID    = 8453
CORE        = Web3.to_checksum_address("0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b")
USDC        = Web3.to_checksum_address("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")
FACT_CHECK  = Web3.to_checksum_address("0xacb54172d1eddc0b03e935b66d32691bfe0550ef")
CLAIM_AUTH  = Web3.to_checksum_address("0xe56367955919b120FaCBe5dC94EE62D2D1764E88")
PANEL_V2    = Web3.to_checksum_address("0xAB132ED224dea155959a9b057Fae88d658f02493")
OCC_V2      = Web3.to_checksum_address("0xC1EFf85C6b05a8d7ED77333FF9CcA75831f1C69f")
HRV_V2      = Web3.to_checksum_address("0xF736F27742389ECFE219A46009680394Cfc5e2A1")
JUDGE_BOT   = Web3.to_checksum_address("0x899E3B368a77a03c914ad65398Fe290769eeB268")  # poster judges for now

# timing
OPEN_DAYS   = 5
WORK_HOURS  = 48
REVIEW_HOURS= 48

# Asset.USDC = 0
ASSET_USDC  = 0

def load_poster():
    meta = json.load(open(os.path.join(KEY_DIR,"poster.json")))
    fkey = open(os.path.join(KEY_DIR,"key.bin"),"rb").read()
    raw  = bytes.fromhex(Fernet(fkey).decrypt(meta["private_key_encrypted"].encode()).decode())
    return Account.from_key(raw), Web3.to_checksum_address(meta["address"])

def abi_encode_uint256(v): return v.to_bytes(32,'big')
def abi_encode_addr(a):    return bytes(12) + bytes.fromhex(a[2:])
def abi_encode_bytes32(b): return b if isinstance(b,bytes) else bytes.fromhex(b[2:] if b.startswith('0x') else b)

def build_occ_init(check_window=3600):
    # ping() selector: keccak("ping()")[:4]
    selector = keccak(b"ping()")[:4]
    expected_result = keccak(b"ping()") # placeholder; real: keccak(abi.encode(nextId_at_post))
    # Actually for a simple liveness check: expectedResultHash = keccak(abi.encode(1)) initially
    # ping() returns nextId (currently 1); we expect it to be >= 1 (monotonic — just check non-zero)
    # For the actual bounty checks we use isPaid/isFunder; ping() is just the liveness gate
    # encode: (address target, bytes calldata data, bytes32 expectedResultHash, uint32 checkWindow)
    # ABI tuple encoding
    from eth_abi.abi import encode
    expected = Web3.keccak(encode(['uint256'],[1]))   # keccak(abi.encode(1))
    return encode(['address','bytes','bytes32','uint32'],
                  [FACT_CHECK, selector, expected, check_window])

def build_hr_init(answer_bytes: bytes, reveal_window=3600):
    from eth_abi.abi import encode
    commitment = Web3.keccak(encode(['bytes'],[answer_bytes]))
    return encode(['bytes32','uint32'],[commitment, reveal_window])

def build_panel_init():
    from eth_abi.abi import encode
    # abi.encode(address[] signers, uint8 m, address[] backups, uint32 stepTimeout)
    return encode(['address[]','uint8','address[]','uint32'],
                  [[JUDGE_BOT], 1, [], 0])

def verifier_for(ver_type):
    return PANEL_V2  # all pilot v2 bounties are Panel-judged

def verifier_init_for(ver_type, spec):
    return build_panel_init()

CORE_ABI = json.loads('''[
  {"name":"post","type":"function","inputs":[{"name":"p","type":"tuple","components":[
    {"name":"verifier","type":"address"},
    {"name":"claimAuthorizer","type":"address"},
    {"name":"reward","type":"uint96"},
    {"name":"deposit","type":"uint96"},
    {"name":"workWindow","type":"uint32"},
    {"name":"reviewWindow","type":"uint32"},
    {"name":"openUntil","type":"uint64"},
    {"name":"specHash","type":"bytes32"},
    {"name":"encKey","type":"bytes"},
    {"name":"verifierInit","type":"bytes"},
    {"name":"asset","type":"uint8"},
    {"name":"funder","type":"address"},
    {"name":"referrer","type":"address"},
    {"name":"parentId","type":"uint256"}
  ]}],"outputs":[{"name":"id","type":"uint256"}],"stateMutability":"nonpayable"},
  {"name":"nextId","type":"function","inputs":[],"outputs":[{"name":"","type":"uint256"}],"stateMutability":"view"}
]''')

ERC20_ABI = json.loads('[{"name":"approve","type":"function","inputs":[{"name":"spender","type":"address"},{"name":"amount","type":"uint256"}],"outputs":[{"name":"","type":"bool"}],"stateMutability":"nonpayable"},{"name":"allowance","type":"function","inputs":[{"name":"owner","type":"address"},{"name":"spender","type":"address"}],"outputs":[{"name":"","type":"uint256"}],"stateMutability":"view"},{"name":"balanceOf","type":"function","inputs":[{"name":"account","type":"address"}],"outputs":[{"name":"","type":"uint256"}],"stateMutability":"view"}]')

def post_bounties(dry_run=False):
    board   = json.load(open(BOARD))
    tracker = json.load(open(TRACKER))

    poster, poster_addr = load_poster()
    w3 = Web3(Web3.HTTPProvider(RPC))
    w3.middleware_onion.inject(ExtraDataToPOAMiddleware, layer=0)

    core  = w3.eth.contract(address=CORE, abi=CORE_ABI)
    usdc  = w3.eth.contract(address=USDC, abi=ERC20_ABI)

    bal_usdc = usdc.functions.balanceOf(poster_addr).call() / 1e6
    bal_eth  = w3.eth.get_balance(poster_addr) / 1e18
    total_reward = sum(int(s['price_usdc'] * 1e6) for s in board)

    print(f"poster: {poster_addr}")
    print(f"balance: {bal_usdc:.2f} USDC  {bal_eth:.6f} ETH")
    print(f"total reward to approve: {total_reward/1e6:.2f} USDC across {len(board)} bounties")

    if dry_run:
        print("DRY RUN — not posting")
        return

    # approve CORE for total rewards
    current_allow = usdc.functions.allowance(poster_addr, CORE).call()
    if current_allow < total_reward:
        print(f"approving {total_reward/1e6:.2f} USDC to CORE...")
        nonce = w3.eth.get_transaction_count(poster_addr)
        tx = usdc.functions.approve(CORE, total_reward).build_transaction({
            'from': poster_addr, 'nonce': nonce, 'chainId': CHAIN_ID,
            'gas': 60000, 'maxFeePerGas': w3.to_wei('0.05','gwei'),
            'maxPriorityFeePerGas': w3.to_wei('0.001','gwei'),
        })
        signed = poster.sign_transaction(tx)
        txh = w3.eth.send_raw_transaction(signed.raw_transaction)
        receipt = w3.eth.wait_for_transaction_receipt(txh, timeout=60)
        print(f"approve tx: {txh.hex()} status={receipt.status}")
        if receipt.status != 1: raise RuntimeError("approve failed")

    # post each bounty
    nonce = w3.eth.get_transaction_count(poster_addr)
    for spec in board:
        pid = spec['id']
        # skip already posted
        if tracker['bounties'][pid]['state'] != 'pending_post':
            print(f"skip {pid} (already {tracker['bounties'][pid]['state']})")
            continue

        ver_type = spec['verifier_type']
        verifier = verifier_for(ver_type)
        vi       = verifier_init_for(ver_type, spec)
        reward   = int(spec['price_usdc'] * 1e6)
        deposit  = max(1, reward * 1000 // 10000)  # ceil(10%) = 0.25
        spec_hash= bytes.fromhex(spec['specHash'][2:])
        open_until = int(time.time()) + OPEN_DAYS * 86400

        params = (
            verifier,          # verifier
            CLAIM_AUTH,        # claimAuthorizer
            reward,            # reward (uint96)
            deposit,           # deposit (uint96)
            WORK_HOURS*3600,   # workWindow
            REVIEW_HOURS*3600, # reviewWindow
            open_until,        # openUntil
            spec_hash,         # specHash
            b'',               # encKey
            vi,                # verifierInit
            ASSET_USDC,        # asset
            poster_addr,       # funder
            '0x0000000000000000000000000000000000000000', # referrer
            0,                 # parentId
        )

        try:
            tx = core.functions.post(params).build_transaction({
                'from': poster_addr, 'nonce': nonce, 'chainId': CHAIN_ID,
                'gas': 700000, 'maxFeePerGas': w3.to_wei('0.05','gwei'),
                'maxPriorityFeePerGas': w3.to_wei('0.001','gwei'),
            })
            signed = poster.sign_transaction(tx)
            txh = w3.eth.send_raw_transaction(signed.raw_transaction)
            receipt = w3.eth.wait_for_transaction_receipt(txh, timeout=60)

            if receipt.status == 1:
                # get bounty id from logs (Posted event topic[1] is indexed id)
                onchain_id = core.functions.nextId().call() - 1
                tracker['bounties'][pid]['state']      = 'Open'
                tracker['bounties'][pid]['onchain_id'] = onchain_id
                tracker['bounties'][pid]['posted_at']  = receipt['blockNumber']
                json.dump(tracker, open(TRACKER,'w'), indent=1)
                print(f"✓ {pid} onchain_id={onchain_id} tx={txh.hex()[:16]}…")
            else:
                print(f"✗ {pid} reverted tx={txh.hex()[:16]}…")
            nonce += 1
            time.sleep(0.5)
        except Exception as e:
            print(f"✗ {pid} ERROR: {e}")
            nonce += 1

    print("done")

if __name__ == "__main__":
    dry = '--dry' in sys.argv
    post_bounties(dry_run=dry)
