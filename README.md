# RentVault — Decentralized Rental Security Deposit Escrow DApp

A full-stack Web3 decentralized application built on Ethereum Sepolia to eliminate unilateral security deposit withholding and opaque checkout disputes in residential and commercial leasing.

## Live Deployment (Ethereum Sepolia Testnet)
- **Contract Name:** `RentVaultEscrow`
- **Network:** Ethereum Sepolia (Chain ID: `11155111`)
- **Contract Address:** `0x01c755bC8a772058D94B74CfB3892Bf6505ce154`
- **Deployment Tx Hash:** `0x072b2cd2ab0ed77934c5dde0c4a42c1e325e0ab4c573f5b373b5ef8c1a8f3bc3`
- **Arbiter Address:** `0x40A95833be8077fA352c7C2c599F7AF3d79D45Ca`

## Key Features
- **Trustless ETH Escrow:** Tenants lock exact security deposits (`fundDeposit`) into smart contract custody rather than personal landlord accounts.
- **5-State Lease Lifecycle:** Enforces strict transitions (`Created` → `Funded` → `Released` or `Disputed` → `Released`, plus `Cancelled`).
- **Arbiter-Backed Split Resolution:** Allows contested deposits to be split transparently (`resolveDispute`) between tenant and landlord.
- **Security & Gas Optimization:** Built with Solidity `^0.8.24`, OpenZeppelin v5 (`ReentrancyGuard`, `Pausable`), Checks-Effects-Interactions (CEI), custom errors, and 32-byte storage slot packing.

## Project Structure
- `contracts/RentVaultEscrow.sol` — Core escrow and dispute smart contract
- `test/RentVaultEscrow.test.js` — 10 automated Hardhat unit tests (100% statement/function/line coverage)
- `scripts/deploy.js` — Sepolia deployment & frontend ABI/address export script
- `frontend/` — Browser Web3 DApp (`index.html`, `app.js`, `ethers.umd.min.js`, `contract-config.js`)

## How to Run Locally
```bash
npm install
npx hardhat test
npx hardhat coverage
npx serve frontend
