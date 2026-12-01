// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title BullVault — testnet deposit vault for Bull Rome.
/// @notice Users deposit Hadrian test USDC (the chain gas token) and withdraw it.
/// A minimal building block for the Bull Rome trading app: one shared vault
/// where a trader's balance is tracked on-chain before any trade settles.
contract BullVault {
    mapping(address => uint256) public balances;
    uint256 public totalDeposited;
    uint256 public depositCount;

    event Deposited(address indexed user, uint256 amount, uint256 balance);
    event Withdrawn(address indexed user, uint256 amount, uint256 balance);

    /// @notice Deposit test USDC into the vault (payable in the gas token).
    function deposit() external payable {
        require(msg.value > 0, "deposit must be > 0");
        balances[msg.sender] += msg.value;
        totalDeposited += msg.value;
        depositCount++;
        emit Deposited(msg.sender, msg.value, balances[msg.sender]);
    }

    /// @notice Withdraw up to the caller's vault balance.
    function withdraw(uint256 amount) external {
        require(amount > 0, "amount must be > 0");
        require(balances[msg.sender] >= amount, "insufficient vault balance");
        balances[msg.sender] -= amount;
        totalDeposited -= amount;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "withdraw transfer failed");
        emit Withdrawn(msg.sender, amount, balances[msg.sender]);
    }

    /// @notice Vault balance of a user.
    function balanceOf(address user) external view returns (uint256) {
        return balances[user];
    }
}
