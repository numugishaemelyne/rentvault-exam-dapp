const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  console.log("Deploying RentVaultEscrow with account:", deployer.address);

  const balance = await hre.ethers.provider.getBalance(deployer.address);
  console.log("Account balance:", hre.ethers.formatEther(balance), "ETH");

  // Set deployer as the initial dispute arbiter (can also pass a separate arbiter address via env)
  const arbiterAddress = process.env.ARBITER_ADDRESS || deployer.address;

  const Factory = await hre.ethers.getContractFactory("RentVaultEscrow");
  const escrow = await Factory.deploy(arbiterAddress);
  await escrow.waitForDeployment();

  const contractAddress = await escrow.getAddress();
  const deployTx = escrow.deploymentTransaction();

  console.log("----------------------------------------------------");
  console.log("RentVaultEscrow deployed to:", contractAddress);
  console.log("Deployment Transaction Hash:", deployTx ? deployTx.hash : "N/A");
  console.log("Configured Arbiter Address: ", arbiterAddress);
  console.log("Network:                    ", hre.network.name);
  console.log("----------------------------------------------------");

  // Automatically save ABI and deployed address for the frontend
  const artifact = await hre.artifacts.readArtifact("RentVaultEscrow");
  const frontendConfig = {
    network: hre.network.name,
    chainId: hre.network.config.chainId || 11155111,
    contractAddress,
    arbiterAddress,
    deploymentTxHash: deployTx ? deployTx.hash : "",
    abi: artifact.abi,
  };

  const outPath = path.join(__dirname, "..", "frontend", "contract-config.js");
  fs.writeFileSync(
    outPath,
    `window.RENTVAULT_CONFIG = ${JSON.stringify(frontendConfig, null, 2)};\n`
  );
  console.log("Saved frontend config to:", outPath);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});