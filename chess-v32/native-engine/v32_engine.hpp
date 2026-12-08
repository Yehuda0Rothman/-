#pragma once

#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <string>
#include <vector>

namespace v32 {

using Bitboard = std::uint64_t;

constexpr int WHITE = 0;
constexpr int BLACK = 1;
constexpr int PAWN = 0;
constexpr int KNIGHT = 1;
constexpr int BISHOP = 2;
constexpr int ROOK = 3;
constexpr int QUEEN = 4;
constexpr int KING = 5;
constexpr int NO_SQUARE = -1;
constexpr int MAX_PLY = 128;
constexpr int MATE_SCORE = 30000;
constexpr int INF_SCORE = 32000;

struct Move {
    std::uint8_t from = 0;
    std::uint8_t to = 0;
    std::uint8_t promotion = 0; // piece type + 1; 0 means no promotion
    std::uint8_t flags = 0;

    friend bool operator==(const Move&, const Move&) = default;
    [[nodiscard]] bool isNull() const { return from == to && flags == 0; }
};

struct SearchLimits {
    int depth = 64;
    int moveTimeMs = 0;
    std::uint64_t nodeLimit = 0;
};

struct SearchResult {
    Move bestMove{};
    int score = 0;       // centipawns from the side-to-move perspective
    int depth = 0;
    std::uint64_t nodes = 0;
    std::uint64_t timeMs = 0;
    bool hasMove = false;
};

class Position;

// Static Exchange Evaluation: estimates the material result of a capture sequence.
// Returns a centipawn score from the side-to-move perspective.
[[nodiscard]] int staticExchangeEvaluation(const Position& position, const Move& move);

class Position {
public:
    Position();
    explicit Position(const std::string& fen);

    bool setFen(const std::string& fen, std::string* error = nullptr);
    [[nodiscard]] std::string fen() const;
    [[nodiscard]] int sideToMove() const { return side_; }
    [[nodiscard]] std::uint64_t hash() const { return hash_; }
    [[nodiscard]] int halfmoveClock() const { return halfmove_; }
    [[nodiscard]] int fullmoveNumber() const { return fullmove_; }
    [[nodiscard]] int kingSquare(int side) const { return kingSquare_[side]; }
    [[nodiscard]] Bitboard pieces(int side, int type) const { return pieces_[side][type]; }
    [[nodiscard]] Bitboard occupancy(int side) const { return occupancy_[side]; }
    [[nodiscard]] Bitboard occupied() const { return occupancy_[WHITE] | occupancy_[BLACK]; }
    [[nodiscard]] int pieceAt(int square) const { return board_[square]; }

    [[nodiscard]] bool isSquareAttacked(int square, int bySide) const;
    [[nodiscard]] bool inCheck(int side) const;
    [[nodiscard]] std::vector<Move> legalMoves();
    [[nodiscard]] std::vector<Move> pseudoMoves(bool capturesOnly = false) const;
    [[nodiscard]] int repetitionCount() const;
    [[nodiscard]] bool isInsufficientMaterial() const;

    struct Undo {
        int movedPiece = 0;
        int capturedPiece = 0;
        int capturedSquare = NO_SQUARE;
        int oldCastling = 0;
        int oldEpSquare = NO_SQUARE;
        bool oldEpHashActive = false;
        int oldHalfmove = 0;
        int oldFullmove = 1;
        int oldKingSquare = NO_SQUARE;
        std::uint64_t oldHash = 0;
    };

    Undo makeMove(const Move& move);
    void unmakeMove(const Move& move, const Undo& undo);
    void makeNullMove(Undo& undo);
    void unmakeNullMove(const Undo& undo);
    [[nodiscard]] bool isLegalMove(const Move& move);

    static Move parseUciMove(const std::string& text, const Position& position, bool* ok = nullptr);
    static std::string moveToUci(const Move& move);

private:
    std::array<int, 64> board_{}; // 0 = empty; otherwise side * 6 + type + 1
    std::array<std::array<Bitboard, 6>, 2> pieces_{};
    std::array<Bitboard, 2> occupancy_{};
    std::array<int, 2> kingSquare_{{4, 60}};
    int side_ = WHITE;
    int castling_ = 15; // KQkq = bits 0..3
    int epSquare_ = NO_SQUARE;
    bool epHashActive_ = false;
    int halfmove_ = 0;
    int fullmove_ = 1;
    std::uint64_t hash_ = 0;
    std::vector<std::uint64_t> history_;

    void clear();
    void addPiece(int square, int pieceCode);
    void removePiece(int square);
    void movePiece(int from, int to);
    void recomputeHash();
    [[nodiscard]] bool hasLegalEnPassantCapture() const;
    [[nodiscard]] int encodePiece(int side, int type) const;
    [[nodiscard]] int pieceSide(int pieceCode) const;
    [[nodiscard]] int pieceType(int pieceCode) const;
    friend class Engine;
};

class Engine {
public:
    explicit Engine(std::size_t hashMegabytes = 32);
    void setHashSize(std::size_t hashMegabytes);
    void clearHash();
    void requestStop() { stop_.store(true, std::memory_order_relaxed); }
    void resetStop() { stop_.store(false, std::memory_order_relaxed); }
    [[nodiscard]] SearchResult search(Position position, const SearchLimits& limits);
    [[nodiscard]] std::uint64_t perft(Position& position, int depth);
    [[nodiscard]] std::string name() const { return "V32 Native"; }

private:
    enum Bound : std::uint8_t { EXACT = 1, LOWER = 2, UPPER = 3 };
    struct TTEntry {
        std::uint64_t key = 0;
        Move move{};
        std::int16_t score = 0;
        std::int8_t depth = -1;
        std::uint8_t bound = 0;
        std::uint8_t age = 0;
    };

    std::vector<TTEntry> tt_;
    std::size_t ttMask_ = 0;
    std::array<std::array<Move, 2>, MAX_PLY> killers_{};
    std::array<std::array<std::array<int, 64>, 64>, 2> history_{};
    std::atomic<bool> stop_{false};
    std::chrono::steady_clock::time_point startTime_{};
    std::chrono::steady_clock::time_point deadline_{};
    std::uint64_t nodes_ = 0;
    std::uint64_t nodeLimit_ = 0;
    std::uint8_t age_ = 0;

    [[nodiscard]] int evaluate(const Position& position) const;
    [[nodiscard]] int moveScore(const Position& position, const Move& move, const Move& ttMove, int ply) const;
    void orderMoves(const Position& position, std::vector<Move>& moves, const Move& ttMove, int ply) const;
    void checkStop();
    [[nodiscard]] int scoreFromTT(int score, int ply) const;
    [[nodiscard]] int scoreToTT(int score, int ply) const;
    [[nodiscard]] int quiescence(Position& position, int alpha, int beta, int ply, int qPly);
    [[nodiscard]] int negamax(Position& position, int depth, int alpha, int beta, int ply, bool allowNull, int checkExtensionBudget);
    [[nodiscard]] int searchRoot(Position& position, std::vector<Move>& moves, int depth, int alpha, int beta, Move& bestMove);
    void storeTT(std::uint64_t key, int depth, int score, Bound bound, const Move& move, int ply);
    [[nodiscard]] const TTEntry* probeTT(std::uint64_t key) const;
};

} // namespace v32
