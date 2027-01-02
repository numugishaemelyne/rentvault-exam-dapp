require("dotenv").config();
const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");

async function main() {
  const provider = new ethers.JsonRpcProvider(process.env.SEPOLIA_RPC_URL);
  const landlord = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
  const tenant = new ethers.Wallet(process.env.TENANT_PRIVATE_KEY, provider);

  const artifact = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "..", "artifacts", "contracts", "RentVaultEscrow.sol", "RentVaultEscrow.json"),
      "utf8"
    )
  );

  const contractAddress = "0x01c755bC8a772058D94B74CfB3892Bf6505ce154";
  const landlordContract = new ethers.Contract(contractAddress, artifact.abi, landlord);
  const tenantContract = new ethers.Contract(contractAddress, artifact.abi, tenant);

  const depositWei = ethers.parseEther("0.001");
  const endDate = Math.floor(Date.now() / 1000) + 30 * 86400;

  console.log("1. Creating Lease #1 from Landlord:", landlord.address);
  const tx1 = await landlordContract.createLease(tenant.address, depositWei, endDate, "Kigali-Apt-4B-Inspection-CID");
  console.log("   createLease Tx Hash:", tx1.hash);
  await tx1.wait();
  console.log("   Confirmed!\n");

  console.log("2. Funding Deposit (0.001 ETH) from Tenant:", tenant.address);
  const tx2 = await tenantContract.fundDeposit(1, { value: depositWei });
  console.log("   fundDeposit Tx Hash:", tx2.hash);
  await tx2.wait();
  console.log("   Confirmed!\n");

  console.log("3. Approving Full Refund from Landlord:", landlord.address);
  const tx3 = await landlordContract.approveFullRefund(1);
  console.log("   approveFullRefund Tx Hash:", tx3.hash);
  await tx3.wait();
  console.log("   Confirmed! Lease #1 is now Released on Sepolia.");
}

main().catch(console.error);
