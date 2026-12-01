// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title BullBoard — testnet price board for Bull Rome.
/// @notice Anyone can post a price quote for a symbol (e.g. "ROME/USDC").
/// The board keeps the latest quote per symbol plus a total count, so the
/// Bull Rome trading app can read fresh testnet prices from one contract.
contract BullBoard {
    struct Quote {
        uint256 price; // price with 6 decimals, e.g. 1000000 = 1.00
        uint256 updatedAt;
        address poster;
    }

    mapping(string => Quote) private quotes;
    uint256 public quoteCount;

    event Quoted(string indexed symbol, uint256 price, address indexed poster);

    /// @notice Post (or update) a price quote for a symbol.
    function postQuote(string calldata symbol, uint256 price) external {
        require(bytes(symbol).length > 0, "symbol required");
        require(price > 0, "price must be > 0");
        quotes[symbol] = Quote({
            price: price,
            updatedAt: block.timestamp,
            poster: msg.sender
        });
        quoteCount++;
        emit Quoted(symbol, price, msg.sender);
    }

    /// @notice Latest quote for a symbol: price, timestamp, poster.
    function getQuote(
        string calldata symbol
    ) external view returns (uint256 price, uint256 updatedAt, address poster) {
        Quote storage q = quotes[symbol];
        return (q.price, q.updatedAt, q.poster);
    }

    /// @notice Latest price for a symbol (0 if never quoted).
    function priceOf(string calldata symbol) external view returns (uint256) {
        return quotes[symbol].price;
    }
}
