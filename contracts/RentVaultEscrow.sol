// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title RentVaultEscrow
/// @author NUMUGISHA Marie Emelyne
/// @notice Decentralized rental security deposit escrow and dispute resolution contract.
/// @dev Uses OpenZeppelin v5 ReentrancyGuard & Pausable, Checks-Effects-Interactions, and custom errors.
contract RentVaultEscrow is ReentrancyGuard, Pausable {
    enum LeaseStatus {
        Created,   // 0: Agreement registered, awaiting tenant deposit
        Funded,    // 1: Security deposit locked in escrow
        Disputed,  // 2: Contested checkout; awaiting arbiter split decision
        Released,  // 3: Deposit settled and paid out
        Cancelled  // 4: Cancelled before funding
    }

    struct Lease {
        address landlord;        // Slot 0: 20 bytes
        uint64 leaseEndDate;     // Slot 0: 8 bytes
        LeaseStatus status;      // Slot 0: 1 byte
        bool landlordApproved;   // Slot 0: 1 byte
        bool tenantApproved;     // Slot 0: 1 byte (31/32 bytes packed into Slot 0!)
        address tenant;          // Slot 1: 20 bytes
        uint256 depositAmount;   // Slot 2: 32 bytes (required deposit in wei)
        uint256 lockedBalance;   // Slot 3: 32 bytes (actual ETH held in escrow)
        string propertyRef;      // Slot 4+: Off-chain IPFS lease/inspection CID or property code
    }

    address public immutable arbiter;
    uint256 public nextLeaseId = 1;

    mapping(uint256 => Lease) private _leases;

    // --- Custom Errors (Gas-Efficient 4-Byte Selectors) ---
    error ZeroAddress();
    error ZeroDepositAmount();
    error InvalidLeaseEndDate();
    error SamePartyNotAllowed();
    error LeaseNotFound();
    error UnauthorizedCaller();
    error InvalidLeaseStatus(LeaseStatus expected, LeaseStatus actual);
    error IncorrectDepositValue(uint256 expected, uint256 sent);
    error LeaseNotYetEnded();
    error InvalidSplitAmounts();
    error TransferFailed();

    // --- Indexed Events ---
    event LeaseCreated(
        uint256 indexed leaseId,
        address indexed landlord,
        address indexed tenant,
        uint256 depositAmount,
        uint64 leaseEndDate,
        string propertyRef
    );
    event DepositFunded(uint256 indexed leaseId, address indexed tenant, uint256 amount);
    event ReleaseApproved(uint256 indexed leaseId, address indexed approver);
    event DepositReleased(
        uint256 indexed leaseId,
        address indexed tenant,
        uint256 tenantPayout,
        address indexed landlord,
        uint256 landlordPayout
    );
    event DisputeRaised(uint256 indexed leaseId, address indexed raisedBy, string reason);
    event DisputeResolved(
        uint256 indexed leaseId,
        address indexed arbiter,
        uint256 tenantShare,
        uint256 landlordShare
    );
    event LeaseCancelled(uint256 indexed leaseId, address indexed cancelledBy);

    modifier onlyArbiter() {
        if (msg.sender != arbiter) revert UnauthorizedCaller();
        _;
    }

    /// @notice Sets the neutral dispute arbiter upon deployment.
    /// @param _arbiter Address authorized to resolve disputed deposits and pause in emergencies.
    constructor(address _arbiter) {
        if (_arbiter == address(0)) revert ZeroAddress();
        arbiter = _arbiter;
    }

    /// @notice Emergency pause triggered by the arbiter.
    function pause() external onlyArbiter {
        _pause();
    }

    /// @notice Unpauses contract operations after an incident is resolved.
    function unpause() external onlyArbiter {
        _unpause();
    }

    /// @notice Registers a new rental deposit agreement between a landlord and tenant.
    /// @param tenant Wallet address of the renting tenant.
    /// @param depositAmount Exact security deposit required in wei.
    /// @param leaseEndDate UNIX timestamp when the rental period ends.
    /// @param propertyRef Property identifier or IPFS lease inspection hash.
    /// @return leaseId Sequential ID of the newly created lease.
    function createLease(
        address tenant,
        uint256 depositAmount,
        uint64 leaseEndDate,
        string calldata propertyRef
    ) external whenNotPaused returns (uint256 leaseId) {
        if (tenant == address(0)) revert ZeroAddress();
        if (tenant == msg.sender) revert SamePartyNotAllowed();
        if (depositAmount == 0) revert ZeroDepositAmount();
        if (leaseEndDate <= uint64(block.timestamp)) revert InvalidLeaseEndDate();

        leaseId = nextLeaseId;
        unchecked {
            ++nextLeaseId;
        }

        _leases[leaseId] = Lease({
            landlord: msg.sender,
            leaseEndDate: leaseEndDate,
            status: LeaseStatus.Created,
            landlordApproved: false,
            tenantApproved: false,
            tenant: tenant,
            depositAmount: depositAmount,
            lockedBalance: 0,
            propertyRef: propertyRef
        });

        emit LeaseCreated(leaseId, msg.sender, tenant, depositAmount, leaseEndDate, propertyRef);
    }

    /// @notice Allows the designated tenant to lock the exact security deposit in escrow.
    /// @param leaseId The ID of the lease to fund.
    function fundDeposit(uint256 leaseId) external payable whenNotPaused nonReentrant {
        Lease storage lease = _leases[leaseId];
        if (lease.landlord == address(0)) revert LeaseNotFound();
        if (msg.sender != lease.tenant) revert UnauthorizedCaller();
        if (lease.status != LeaseStatus.Created) {
            revert InvalidLeaseStatus(LeaseStatus.Created, lease.status);
        }
        if (msg.value != lease.depositAmount) {
            revert IncorrectDepositValue(lease.depositAmount, msg.value);
        }

        lease.lockedBalance = msg.value;
        lease.status = LeaseStatus.Funded;

        emit DepositFunded(leaseId, msg.sender, msg.value);
    }

    /// @notice Allows landlord or tenant to approve full refund of the deposit back to the tenant.
    /// @dev Once both parties approve (or landlord approves unilaterally), funds transfer immediately.
    /// @param leaseId The ID of the funded lease.
    function approveFullRefund(uint256 leaseId) external whenNotPaused nonReentrant {
        Lease storage lease = _leases[leaseId];
        if (lease.landlord == address(0)) revert LeaseNotFound();
        if (lease.status != LeaseStatus.Funded) {
            revert InvalidLeaseStatus(LeaseStatus.Funded, lease.status);
        }

        if (msg.sender == lease.landlord) {
            lease.landlordApproved = true;
        } else if (msg.sender == lease.tenant) {
            lease.tenantApproved = true;
        } else {
            revert UnauthorizedCaller();
        }

        emit ReleaseApproved(leaseId, msg.sender);

        // If landlord approves (or both parties approve), release 100% back to tenant
        if (lease.landlordApproved) {
            uint256 payout = lease.lockedBalance;
            lease.lockedBalance = 0;
            lease.status = LeaseStatus.Released;

            _safeTransferETH(lease.tenant, payout);
            emit DepositReleased(leaseId, lease.tenant, payout, lease.landlord, 0);
        }
    }

    /// @notice Allows either landlord or tenant to raise a dispute if checkout damages are contested.
    /// @param leaseId The ID of the funded lease.
    /// @param reason Brief explanation or IPFS evidence reference for the dispute.
    function raiseDispute(uint256 leaseId, string calldata reason) external whenNotPaused {
        Lease storage lease = _leases[leaseId];
        if (lease.landlord == address(0)) revert LeaseNotFound();
        if (msg.sender != lease.landlord && msg.sender != lease.tenant) {
            revert UnauthorizedCaller();
        }
        if (lease.status != LeaseStatus.Funded) {
            revert InvalidLeaseStatus(LeaseStatus.Funded, lease.status);
        }

        lease.status = LeaseStatus.Disputed;
        emit DisputeRaised(leaseId, msg.sender, reason);
    }

    /// @notice Allows the neutral arbiter to split a disputed deposit between tenant and landlord.
    /// @param leaseId The ID of the disputed lease.
    /// @param tenantShare Amount in wei refunded to the tenant.
    /// @param landlordShare Amount in wei awarded to the landlord for verified damages.
    function resolveDispute(
        uint256 leaseId,
        uint256 tenantShare,
        uint256 landlordShare
    ) external onlyArbiter whenNotPaused nonReentrant {
        Lease storage lease = _leases[leaseId];
        if (lease.landlord == address(0)) revert LeaseNotFound();
        if (lease.status != LeaseStatus.Disputed) {
            revert InvalidLeaseStatus(LeaseStatus.Disputed, lease.status);
        }
        if (tenantShare + landlordShare != lease.lockedBalance) {
            revert InvalidSplitAmounts();
        }

        lease.lockedBalance = 0;
        lease.status = LeaseStatus.Released;

        if (tenantShare > 0) {
            _safeTransferETH(lease.tenant, tenantShare);
        }
        if (landlordShare > 0) {
            _safeTransferETH(lease.landlord, landlordShare);
        }

        emit DisputeResolved(leaseId, msg.sender, tenantShare, landlordShare);
        emit DepositReleased(leaseId, lease.tenant, tenantShare, lease.landlord, landlordShare);
    }

    /// @notice Allows landlord or tenant to cancel an unfunded lease agreement.
    /// @param leaseId The ID of the unfunded lease.
    function cancelUnfundedLease(uint256 leaseId) external whenNotPaused {
        Lease storage lease = _leases[leaseId];
        if (lease.landlord == address(0)) revert LeaseNotFound();
        if (msg.sender != lease.landlord && msg.sender != lease.tenant) {
            revert UnauthorizedCaller();
        }
        if (lease.status != LeaseStatus.Created) {
            revert InvalidLeaseStatus(LeaseStatus.Created, lease.status);
        }

        lease.status = LeaseStatus.Cancelled;
        emit LeaseCancelled(leaseId, msg.sender);
    }

    /// @notice Returns full details for a given lease ID.
    /// @param leaseId The ID of the lease to query.
    function getLease(uint256 leaseId) external view returns (Lease memory) {
        if (_leases[leaseId].landlord == address(0)) revert LeaseNotFound();
        return _leases[leaseId];
    }

    function _safeTransferETH(address to, uint256 amount) internal {
        (bool success, ) = payable(to).call{value: amount}("");
        if (!success) revert TransferFailed();
    }
}
