// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title BullPool — minimal constant-product AMM for the Bull Rome testnet DEX.
/// @notice Swaps native test USDC (the Hadrian gas token, sent as msg.value)
/// against BULL (BullToken). 0.3% fee on every swap. LP shares are tracked
/// per provider; first provider mints sqrt(usdc * bull) shares, later
/// providers mint proportionally to the smaller side. Checks-effects-
/// interactions plus an inline nonReentrant guard throughout.
interface IBullToken {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

contract BullPool {
    IBullToken public immutable bull;

    uint256 public reserveUSDC;
    uint256 public reserveBULL;
    uint256 public totalShares;
    mapping(address => uint256) public shares;

    bool private locked;

    event LiquidityAdded(address indexed provider, uint256 usdc, uint256 bull, uint256 sharesMinted);
    event LiquidityRemoved(address indexed provider, uint256 usdc, uint256 bull, uint256 sharesBurned);
    event Swapped(address indexed trader, bool usdcIn, uint256 amountIn, uint256 amountOut);

    modifier nonReentrant() {
        require(!locked, "reentrant call");
        locked = true;
        _;
        locked = false;
    }

    constructor(address bullToken) {
        require(bullToken != address(0), "bull token zero");
        bull = IBullToken(bullToken);
    }

    /// @notice Current pool reserves: (test USDC, BULL), both 18 decimals.
    function getReserves() external view returns (uint256 usdc, uint256 bullAmount) {
        return (reserveUSDC, reserveBULL);
    }

    /// @notice Constant-product quote with 0.3% fee (997/1000).
    function getAmountOut(
        uint256 amountIn,
        uint256 reserveIn,
        uint256 reserveOut
    ) public pure returns (uint256) {
        require(amountIn > 0, "amountIn is zero");
        require(reserveIn > 0 && reserveOut > 0, "no liquidity");
        uint256 amountInWithFee = amountIn * 997;
        uint256 numerator = amountInWithFee * reserveOut;
        uint256 denominator = reserveIn * 1000 + amountInWithFee;
        return numerator / denominator;
    }

    /// @notice Add liquidity. Sends test USDC as msg.value and pulls
    /// `bullAmount` BULL from the caller (needs prior ERC20 approval).
    function addLiquidity(uint256 bullAmount) external payable nonReentrant returns (uint256 minted) {
        require(msg.value > 0, "USDC amount is zero");
        require(bullAmount > 0, "BULL amount is zero");
        require(bull.transferFrom(msg.sender, address(this), bullAmount), "BULL transfer failed");
        if (totalShares == 0) {
            minted = sqrt(msg.value * bullAmount);
        } else {
            uint256 byUsdc = (msg.value * totalShares) / reserveUSDC;
            uint256 byBull = (bullAmount * totalShares) / reserveBULL;
            minted = byUsdc < byBull ? byUsdc : byBull;
        }
        require(minted > 0, "minted shares are zero");
        shares[msg.sender] += minted;
        totalShares += minted;
        reserveUSDC += msg.value;
        reserveBULL += bullAmount;
        emit LiquidityAdded(msg.sender, msg.value, bullAmount, minted);
    }

    /// @notice Remove liquidity: burn `shareAmount` LP shares, receive the
    /// proportional share of both reserves.
    function removeLiquidity(uint256 shareAmount) external nonReentrant returns (uint256 usdcOut, uint256 bullOut) {
        require(shareAmount > 0, "shares are zero");
        require(shares[msg.sender] >= shareAmount, "not enough shares");
        usdcOut = (shareAmount * reserveUSDC) / totalShares;
        bullOut = (shareAmount * reserveBULL) / totalShares;
        require(usdcOut > 0 && bullOut > 0, "output is zero");
        shares[msg.sender] -= shareAmount;
        totalShares -= shareAmount;
        reserveUSDC -= usdcOut;
        reserveBULL -= bullOut;
        (bool ok, ) = msg.sender.call{value: usdcOut}("");
        require(ok, "USDC transfer failed");
        require(bull.transfer(msg.sender, bullOut), "BULL transfer failed");
        emit LiquidityRemoved(msg.sender, usdcOut, bullOut, shareAmount);
    }

    /// @notice Swap exact test USDC (msg.value) for BULL. `minOut` is the
    /// slippage guard: reverts if the output is below it.
    function swapExactUSDCForBULL(uint256 minOut) external payable nonReentrant returns (uint256 amountOut) {
        require(msg.value > 0, "amountIn is zero");
        amountOut = getAmountOut(msg.value, reserveUSDC, reserveBULL);
        require(amountOut >= minOut, "slippage: output below minimum");
        reserveUSDC += msg.value;
        reserveBULL -= amountOut;
        require(bull.transfer(msg.sender, amountOut), "BULL transfer failed");
        emit Swapped(msg.sender, true, msg.value, amountOut);
    }

    /// @notice Swap exact BULL for test USDC. Caller needs prior ERC20 approval.
    function swapExactBULLForUSDC(uint256 amountIn, uint256 minOut) external nonReentrant returns (uint256 amountOut) {
        require(amountIn > 0, "amountIn is zero");
        require(bull.transferFrom(msg.sender, address(this), amountIn), "BULL transfer failed");
        amountOut = getAmountOut(amountIn, reserveBULL, reserveUSDC);
        require(amountOut >= minOut, "slippage: output below minimum");
        reserveBULL += amountIn;
        reserveUSDC -= amountOut;
        (bool ok, ) = msg.sender.call{value: amountOut}("");
        require(ok, "USDC transfer failed");
        emit Swapped(msg.sender, false, amountIn, amountOut);
    }

    /// @notice Babylonian square root (for the first liquidity mint).
    function sqrt(uint256 y) internal pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
    }
}
