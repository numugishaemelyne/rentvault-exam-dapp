let provider;
let signer;
let contract;
const STATUS_LABELS = ["Created", "Funded", "Disputed", "Released", "Cancelled"];

function logMessage(html) {
  const log = document.getElementById("tx-log");
  log.innerHTML = `<div>[${new Date().toLocaleTimeString()}] ${html}</div>` + log.innerHTML;
}

function shortAddr(addr) {
  return addr ? `${addr.slice(0, 6)}...${addr.slice(-4)}` : "—";
}

window.addEventListener("DOMContentLoaded", () => {
  if (window.RENTVAULT_CONFIG) {
    document.getElementById("contract-addr").textContent = window.RENTVAULT_CONFIG.contractAddress;
    document.getElementById("arbiter-addr").textContent = shortAddr(window.RENTVAULT_CONFIG.arbiterAddress);
  }
  document.getElementById("connectBtn").addEventListener("click", connectWallet);
});

async function connectWallet() {
  if (!window.ethereum) {
    alert("MetaMask not detected! Please install MetaMask in your browser.");
    return;
  }

  try {
    provider = new ethers.BrowserProvider(window.ethereum);
    await provider.send("eth_requestAccounts", []);

    const network = await provider.getNetwork();
    if (Number(network.chainId) !== 11155111) {
      try {
        await window.ethereum.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: "0xaa36a7" }], // Sepolia 11155111
        });
        provider = new ethers.BrowserProvider(window.ethereum);
      } catch (switchErr) {
        logMessage("⚠️ Please switch MetaMask to Ethereum Sepolia (Chain ID 11155111).");
        return;
      }
    }

    signer = await provider.getSigner();
    const userAddress = await signer.getAddress();
    const cfg = window.RENTVAULT_CONFIG;

    contract = new ethers.Contract(cfg.contractAddress, cfg.abi, signer);

    document.getElementById("wallet-addr").textContent = shortAddr(userAddress);
    document.getElementById("network-name").textContent = "Sepolia (11155111)";
    document.getElementById("connectBtn").textContent = "Wallet Connected";

    logMessage(`✅ Connected MetaMask wallet: <strong>${userAddress}</strong>`);
    await refreshLeases();
  } catch (err) {
    logMessage(`❌ Connection error: ${err.message}`);
  }
}

async function refreshLeases() {
  if (!contract) return;
  try {
    const nextId = Number(await contract.nextLeaseId());
    document.getElementById("total-leases").textContent = nextId - 1;

    const tbody = document.getElementById("leases-tbody");
    if (nextId === 1) {
      tbody.innerHTML = `<tr><td colspan="7">No leases created yet. Use Card 1 above to create Lease #1.</td></tr>`;
      return;
    }

    let rows = "";
    for (let i = 1; i < nextId; i++) {
      const l = await contract.getLease(i);
      rows += `
        <tr>
          <td>#${i}</td>
          <td>${shortAddr(l.landlord)}</td>
          <td>${shortAddr(l.tenant)}</td>
          <td>${ethers.formatEther(l.depositAmount)}</td>
          <td>${ethers.formatEther(l.lockedBalance)}</td>
          <td><span class="badge">${STATUS_LABELS[Number(l.status)]}</span></td>
          <td>${l.propertyRef}</td>
        </tr>
      `;
    }
    tbody.innerHTML = rows;
  } catch (err) {
    logMessage(`⚠️ Read error: ${err.message}`);
  }
}

async function handleTx(label, txPromise) {
  if (!contract) {
    alert("Please connect MetaMask first.");
    return;
  }
  try {
    logMessage(`⏳ Submitting <strong>${label}</strong> transaction to Sepolia...`);
    const tx = await txPromise;
    logMessage(
      `📡 Tx Sent: <a href="https://etherscan.io{tx.hash}" target="_blank">${tx.hash}</a> (waiting for confirmation...)`
    );
    await tx.wait();
    logMessage(`🎉 <strong>${label}</strong> confirmed on Sepolia!`);
    await refreshLeases();
  } catch (err) {
    logMessage(`❌ ${label} failed: ${err.reason || err.message}`);
  }
}

async function createLease() {
  const tenant = document.getElementById("tenantInput").value.trim();
  const depositEth = document.getElementById("depositInput").value.trim();
  const days = Number(document.getElementById("daysInput").value);
  const propRef = document.getElementById("propRefInput").value.trim();

  const depositWei = ethers.parseEther(depositEth);
  const endDate = Math.floor(Date.now() / 1000) + days * 86400;

  await handleTx("createLease", contract.createLease(tenant, depositWei, endDate, propRef));
}

async function fundDeposit() {
  const id = Number(document.getElementById("actionLeaseId").value);
  const ethVal = document.getElementById("fundEthInput").value.trim();
  await handleTx("fundDeposit", contract.fundDeposit(id, { value: ethers.parseEther(ethVal) }));
}

async function approveRefund() {
  const id = Number(document.getElementById("actionLeaseId").value);
  await handleTx("approveFullRefund", contract.approveFullRefund(id));
}

async function raiseDispute() {
  const id = Number(document.getElementById("disputeLeaseId").value);
  const reason = document.getElementById("disputeReason").value.trim();
  await handleTx("raiseDispute", contract.raiseDispute(id, reason));
}

async function resolveDispute() {
  const id = Number(document.getElementById("disputeLeaseId").value);
  const tShare = ethers.parseEther(document.getElementById("tenantShareInput").value.trim());
  const lShare = ethers.parseEther(document.getElementById("landlordShareInput").value.trim());
  await handleTx("resolveDispute", contract.resolveDispute(id, tShare, lShare));
}
