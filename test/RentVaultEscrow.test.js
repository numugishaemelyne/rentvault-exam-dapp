const { expect } = require("chai");
const { ethers } = require("hardhat");

async function expectRevert(promise, errorName) {
  let failed = false;
  try {
    await promise;
  } catch (err) {
    failed = true;
    if (errorName) {
      expect(err.message).to.include(errorName);
    }
  }
  expect(failed).to.equal(true);
}

describe("RentVaultEscrow — Full Exam Test Suite", function () {
  const depositAmount = ethers.parseEther("0.05");
  const propertyRef = "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

  async function deployFixture() {
    const [arbiter, landlord, tenant, stranger] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("RentVaultEscrow");
    const escrow = await Factory.deploy(arbiter.address);
    const block = await ethers.provider.getBlock("latest");
    const leaseEndDate = block.timestamp + 30 * 86400; // +30 days
    return { escrow, arbiter, landlord, tenant, stranger, leaseEndDate };
  }

  describe("1. Deployment & Lease Creation", function () {
    it("Sets arbiter correctly and reverts if arbiter is zero address", async function () {
      const { escrow, arbiter } = await deployFixture();
      expect(await escrow.arbiter()).to.equal(arbiter.address);

      const Factory = await ethers.getContractFactory("RentVaultEscrow");
      await expectRevert(Factory.deploy(ethers.ZeroAddress), "ZeroAddress");
    });

    it("Creates a lease agreement and stores packed struct data", async function () {
      const { escrow, landlord, tenant, leaseEndDate } = await deployFixture();
      await escrow.connect(landlord).createLease(tenant.address, depositAmount, leaseEndDate, propertyRef);

      expect(Number(await escrow.nextLeaseId())).to.equal(2);
      const lease = await escrow.getLease(1);
      expect(lease.landlord).to.equal(landlord.address);
      expect(lease.tenant).to.equal(tenant.address);
      expect(lease.depositAmount).to.equal(depositAmount);
      expect(Number(lease.status)).to.equal(0); // Created
      expect(lease.propertyRef).to.equal(propertyRef);
    });

    it("Validates createLease edge cases (zero tenant, self-lease, zero deposit, past end date)", async function () {
      const { escrow, landlord, tenant, leaseEndDate } = await deployFixture();
      const block = await ethers.provider.getBlock("latest");

      await expectRevert(escrow.connect(landlord).createLease(ethers.ZeroAddress, depositAmount, leaseEndDate, propertyRef), "ZeroAddress");
      await expectRevert(escrow.connect(landlord).createLease(landlord.address, depositAmount, leaseEndDate, propertyRef), "SamePartyNotAllowed");
      await expectRevert(escrow.connect(landlord).createLease(tenant.address, 0, leaseEndDate, propertyRef), "ZeroDepositAmount");
      await expectRevert(escrow.connect(landlord).createLease(tenant.address, depositAmount, block.timestamp - 10, propertyRef), "InvalidLeaseEndDate");
    });
  });

  describe("2. Deposit Funding & Cancellation", function () {
    it("Locks exact ETH deposit from designated tenant and updates balance", async function () {
      const { escrow, landlord, tenant, leaseEndDate } = await deployFixture();
      await escrow.connect(landlord).createLease(tenant.address, depositAmount, leaseEndDate, propertyRef);

      await escrow.connect(tenant).fundDeposit(1, { value: depositAmount });
      const lease = await escrow.getLease(1);
      expect(Number(lease.status)).to.equal(1); // Funded
      expect(lease.lockedBalance).to.equal(depositAmount);
      expect(await ethers.provider.getBalance(await escrow.getAddress())).to.equal(depositAmount);
    });

    it("Rejects wrong deposit amount, unauthorized funder, double funding, or missing lease", async function () {
      const { escrow, landlord, tenant, stranger, leaseEndDate } = await deployFixture();
      await escrow.connect(landlord).createLease(tenant.address, depositAmount, leaseEndDate, propertyRef);

      await expectRevert(escrow.connect(tenant).fundDeposit(999, { value: depositAmount }), "LeaseNotFound");
      await expectRevert(escrow.connect(stranger).fundDeposit(1, { value: depositAmount }), "UnauthorizedCaller");
      await expectRevert(escrow.connect(tenant).fundDeposit(1, { value: ethers.parseEther("0.01") }), "IncorrectDepositValue");

      await escrow.connect(tenant).fundDeposit(1, { value: depositAmount });
      await expectRevert(escrow.connect(tenant).fundDeposit(1, { value: depositAmount }), "InvalidLeaseStatus");
    });

    it("Allows landlord or tenant to cancel an unfunded lease", async function () {
      const { escrow, landlord, tenant, stranger, leaseEndDate } = await deployFixture();
      await escrow.connect(landlord).createLease(tenant.address, depositAmount, leaseEndDate, propertyRef);

      await expectRevert(escrow.connect(stranger).cancelUnfundedLease(1), "UnauthorizedCaller");
      await expectRevert(escrow.connect(landlord).cancelUnfundedLease(999), "LeaseNotFound");

      await escrow.connect(tenant).cancelUnfundedLease(1);
      const lease = await escrow.getLease(1);
      expect(Number(lease.status)).to.equal(4); // Cancelled

      await expectRevert(escrow.connect(landlord).cancelUnfundedLease(1), "InvalidLeaseStatus");
    });
  });

  describe("3. Mutual / Landlord Full Refund Settlement", function () {
    it("Tracks tenant approval and releases 100% ETH when landlord approves", async function () {
      const { escrow, landlord, tenant, stranger, leaseEndDate } = await deployFixture();
      await escrow.connect(landlord).createLease(tenant.address, depositAmount, leaseEndDate, propertyRef);
      await escrow.connect(tenant).fundDeposit(1, { value: depositAmount });

      await expectRevert(escrow.connect(stranger).approveFullRefund(1), "UnauthorizedCaller");
      await expectRevert(escrow.connect(landlord).approveFullRefund(999), "LeaseNotFound");

      // Tenant approves first (remains Funded until landlord approves)
      await escrow.connect(tenant).approveFullRefund(1);
      let lease = await escrow.getLease(1);
      expect(lease.tenantApproved).to.equal(true);
      expect(Number(lease.status)).to.equal(1); // Still Funded

      // Landlord approves -> full deposit transfers back to tenant
      const beforeBalance = await ethers.provider.getBalance(tenant.address);
      await escrow.connect(landlord).approveFullRefund(1);
      const afterBalance = await ethers.provider.getBalance(tenant.address);

      expect(afterBalance - beforeBalance).to.equal(depositAmount);
      lease = await escrow.getLease(1);
      expect(Number(lease.status)).to.equal(3); // Released
      expect(lease.lockedBalance).to.equal(0n);

      await expectRevert(escrow.connect(landlord).approveFullRefund(1), "InvalidLeaseStatus");
    });
  });

  describe("4. Dispute Raising & Arbiter Split Resolution", function () {
    it("Allows landlord or tenant to raise dispute and arbiter to split payout", async function () {
      const { escrow, arbiter, landlord, tenant, stranger, leaseEndDate } = await deployFixture();
      await escrow.connect(landlord).createLease(tenant.address, depositAmount, leaseEndDate, propertyRef);
      await escrow.connect(tenant).fundDeposit(1, { value: depositAmount });

      await expectRevert(escrow.connect(stranger).raiseDispute(1, "Invalid"), "UnauthorizedCaller");
      await expectRevert(escrow.connect(landlord).raiseDispute(999, "Missing"), "LeaseNotFound");

      await escrow.connect(landlord).raiseDispute(1, "Broken window glass at checkout");
      let lease = await escrow.getLease(1);
      expect(Number(lease.status)).to.equal(2); // Disputed

      // Double dispute reverts
      await expectRevert(escrow.connect(tenant).raiseDispute(1, "Already disputed"), "InvalidLeaseStatus");

      // Non-arbiter or mismatched split amounts revert
      const tenantShare = ethers.parseEther("0.03");
      const landlordShare = ethers.parseEther("0.02");
      await expectRevert(escrow.connect(stranger).resolveDispute(1, tenantShare, landlordShare), "UnauthorizedCaller");
      await expectRevert(escrow.connect(arbiter).resolveDispute(999, tenantShare, landlordShare), "LeaseNotFound");
      await expectRevert(escrow.connect(arbiter).resolveDispute(1, tenantShare, ethers.parseEther("0.01")), "InvalidSplitAmounts");

      const tenantBefore = await ethers.provider.getBalance(tenant.address);
      const landlordBefore = await ethers.provider.getBalance(landlord.address);

      await escrow.connect(arbiter).resolveDispute(1, tenantShare, landlordShare);

      const tenantAfter = await ethers.provider.getBalance(tenant.address);
      const landlordAfter = await ethers.provider.getBalance(landlord.address);

      expect(tenantAfter - tenantBefore).to.equal(tenantShare);
      expect(landlordAfter - landlordBefore).to.equal(landlordShare);

      lease = await escrow.getLease(1);
      expect(Number(lease.status)).to.equal(3); // Released
      expect(lease.lockedBalance).to.equal(0n);

      await expectRevert(escrow.connect(arbiter).resolveDispute(1, tenantShare, landlordShare), "InvalidLeaseStatus");
    });

    it("Handles 100% single-party award in resolveDispute (0 share for other party)", async function () {
      const { escrow, arbiter, landlord, tenant, leaseEndDate } = await deployFixture();
      await escrow.connect(landlord).createLease(tenant.address, depositAmount, leaseEndDate, propertyRef);
      await escrow.connect(tenant).fundDeposit(1, { value: depositAmount });
      await escrow.connect(tenant).raiseDispute(1, "False damage claim");

      await escrow.connect(arbiter).resolveDispute(1, depositAmount, 0);
      const lease = await escrow.getLease(1);
      expect(Number(lease.status)).to.equal(3);
    });
  });

  describe("5. Emergency Circuit Breaker (Pause / Unpause) & View Checks", function () {
    it("Enforces arbiter pause and unpause and handles getLease on missing ID", async function () {
      const { escrow, arbiter, landlord, tenant, stranger, leaseEndDate } = await deployFixture();

      await expectRevert(escrow.getLease(999), "LeaseNotFound");
      await expectRevert(escrow.connect(stranger).pause(), "UnauthorizedCaller");

      await escrow.connect(arbiter).pause();
      await expectRevert(
        escrow.connect(landlord).createLease(tenant.address, depositAmount, leaseEndDate, propertyRef),
        "EnforcedPause"
      );

      await escrow.connect(arbiter).unpause();
      await escrow.connect(landlord).createLease(tenant.address, depositAmount, leaseEndDate, propertyRef);
      expect(Number(await escrow.nextLeaseId())).to.equal(2);
    });
  });
});
