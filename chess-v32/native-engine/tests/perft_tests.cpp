#include "v32_engine.hpp"

#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace v32;

void expectPerft(const std::string& name, const std::string& fen, int depth, std::uint64_t expected) {
    Position position(fen);
    Engine engine(1);
    const std::string beforeFen = position.fen();
    const std::uint64_t beforeHash = position.hash();
    const std::uint64_t beforePawnHash = position.pawnHash();
    const std::uint64_t actual = engine.perft(position, depth);
    if (actual != expected) {
        std::cerr << "FAIL " << name << " depth " << depth << ": expected " << expected << ", got " << actual << '\n';
        std::exit(1);
    }
    if (position.fen() != beforeFen || position.hash() != beforeHash
        || position.pawnHash() != beforePawnHash) {
        std::cerr << "FAIL " << name << ": make/unmake did not restore the position\n";
        std::exit(1);
    }
    std::cout << "PASS " << name << " depth " << depth << " = " << actual << '\n';
}

int main() {
    const std::string start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const std::string kiwipete = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1";
    const std::string position3 = "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1";
    const std::string position4 = "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1";
    const std::string position5 = "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8";
    const std::string position6 = "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10";

    expectPerft("start position", start, 1, 20);
    expectPerft("start position", start, 2, 400);
    expectPerft("start position", start, 3, 8902);
    expectPerft("start position", start, 4, 197281);
    expectPerft("start position", start, 5, 4865609);
    expectPerft("Kiwipete", kiwipete, 1, 48);
    expectPerft("Kiwipete", kiwipete, 2, 2039);
    expectPerft("Kiwipete", kiwipete, 3, 97862);
    expectPerft("Kiwipete", kiwipete, 4, 4085603);
    expectPerft("position 3", position3, 4, 43238);
    expectPerft("position 4", position4, 3, 9467);
    expectPerft("position 5", position5, 3, 62379);
    expectPerft("position 6", position6, 3, 89890);

    Position position(start);
    const auto startHash = position.hash();
    bool parsed = false;
    const Move e2e4 = Position::parseUciMove("e2e4", position, &parsed);
    if (!parsed || !position.isLegalMove(e2e4)) {
        std::cerr << "FAIL UCI move parsing/legal test\n";
        return 1;
    }
    const auto pawnHashBefore = position.pawnHash();
    const auto undo = position.makeMove(e2e4);
    if (position.fen() != "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1") {
        std::cerr << "FAIL FEN after e2e4: " << position.fen() << '\n';
        return 1;
    }
    position.unmakeMove(e2e4, undo);
    if (position.hash() != startHash || position.pawnHash() != pawnHashBefore) {
        std::cerr << "FAIL hash restoration\n";
        return 1;
    }
    std::cout << "PASS move/hash restoration\n";

    // Repetition inside a speculative search line: makeMove records every node on
    // the current branch, and unmakeMove must remove it before another branch.
    Position repetition(start);
    struct HistoryMove { Move move; Position::Undo undo; };
    std::vector<HistoryMove> actualLine;
    std::vector<HistoryMove> speculativeLine;
    auto playForHistory = [](Position& pos, const char* uci, std::vector<HistoryMove>& line) {
        bool parsed = false;
        const Move wanted = Position::parseUciMove(uci, pos, &parsed);
        if (!parsed) return false;
        const auto legal = pos.legalMoves();
        for (const Move& move : legal) {
            if (move == wanted) {
                line.push_back({move, pos.makeMove(move)});
                return true;
            }
        }
        return false;
    };
    const char* knightCycle[] = {"g1f3", "g8f6", "f3g1", "f6g8"};
    for (const char* uci : knightCycle) {
        if (!playForHistory(repetition, uci, actualLine)) {
            std::cerr << "FAIL repetition setup: illegal move " << uci << '\n';
            return 1;
        }
    }
    if (repetition.repetitionCount() != 2) {
        std::cerr << "FAIL repetition setup: first return should be occurrence 2, got "
                  << repetition.repetitionCount() << '\n';
        return 1;
    }
    // Null-move pruning is synthetic: it must not advance the 50-move clock
    // or allow repetitions from an illegal "pass" branch to score as real draws.
    const int halfmoveBeforeNull = repetition.halfmoveClock();
    Position::Undo nullUndo;
    repetition.makeNullMove(nullUndo);
    if (repetition.halfmoveClock() != halfmoveBeforeNull || repetition.repetitionCount() != 0) {
        std::cerr << "FAIL null move changed real-game draw state\n";
        return 1;
    }
    std::vector<HistoryMove> nullBranch;
    if (!playForHistory(repetition, "e7e5", nullBranch) || repetition.repetitionCount() != 0) {
        std::cerr << "FAIL repetition was counted inside a null-move search branch\n";
        return 1;
    }
    for (auto it = nullBranch.rbegin(); it != nullBranch.rend(); ++it)
        repetition.unmakeMove(it->move, it->undo);
    repetition.unmakeNullMove(nullUndo);
    if (repetition.halfmoveClock() != halfmoveBeforeNull || repetition.repetitionCount() != 2) {
        std::cerr << "FAIL null-move rollback did not restore real-game draw state\n";
        return 1;
    }
    std::cout << "PASS synthetic null moves do not affect repetition or 50-move history\n";

    for (const char* uci : knightCycle) {
        if (!playForHistory(repetition, uci, speculativeLine)) {
            std::cerr << "FAIL speculative repetition line: illegal move " << uci << '\n';
            return 1;
        }
    }
    if (repetition.repetitionCount() != 3) {
        std::cerr << "FAIL speculative line should reach third occurrence, got "
                  << repetition.repetitionCount() << '\n';
        return 1;
    }
    for (auto it = speculativeLine.rbegin(); it != speculativeLine.rend(); ++it)
        repetition.unmakeMove(it->move, it->undo);
    if (repetition.repetitionCount() != 2) {
        std::cerr << "FAIL speculative branch history was not removed by unmakeMove\n";
        return 1;
    }
    for (auto it = actualLine.rbegin(); it != actualLine.rend(); ++it)
        repetition.unmakeMove(it->move, it->undo);
    if (repetition.repetitionCount() != 1) {
        std::cerr << "FAIL repetition history did not return to the initial position\n";
        return 1;
    }
    std::cout << "PASS threefold repetition in speculative line and history rollback\n";

    // An uncapturable en-passant target does not distinguish positions for repetition.
    const char* kingCycle[] = {"e1f1", "e8f8", "f1e1", "f8e8"};
    Position noEpCapture("4k3/8/8/3p4/8/8/8/4K3 w - d6 0 1");
    std::vector<HistoryMove> noEpLine;
    for (const char* uci : kingCycle) {
        if (!playForHistory(noEpCapture, uci, noEpLine)) {
            std::cerr << "FAIL uncapturable en-passant repetition setup at " << uci << '\n';
            return 1;
        }
    }
    if (noEpCapture.repetitionCount() != 2) {
        std::cerr << "FAIL uncapturable en-passant square changed repetition identity\n";
        return 1;
    }
    std::cout << "PASS uncapturable en-passant square ignored for repetition\n";

    // A genuinely legal en-passant capture changes the set of legal moves and must count.
    Position legalEpCapture("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
    std::vector<HistoryMove> legalEpLine;
    for (const char* uci : kingCycle) {
        if (!playForHistory(legalEpCapture, uci, legalEpLine)) {
            std::cerr << "FAIL legal en-passant repetition setup at " << uci << '\n';
            return 1;
        }
    }
    if (legalEpCapture.repetitionCount() != 1) {
        std::cerr << "FAIL legal en-passant right was ignored in repetition identity\n";
        return 1;
    }
    std::cout << "PASS legal en-passant right preserved in repetition identity\n";

    // An adjacent pawn pinned on its king's file cannot legally capture en passant.
    Position pinnedEp("k3r3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
    bool pinnedParsed = false;
    const Move pinnedEpMove = Position::parseUciMove("e5d6", pinnedEp, &pinnedParsed);
    if (!pinnedParsed || pinnedEp.isLegalMove(pinnedEpMove)) {
        std::cerr << "FAIL pinned en-passant capture was accepted as legal\n";
        return 1;
    }
    std::vector<HistoryMove> pinnedEpLine;
    const char* pinnedKingCycle[] = {"e1f1", "a8b8", "f1e1", "b8a8"};
    for (const char* uci : pinnedKingCycle) {
        if (!playForHistory(pinnedEp, uci, pinnedEpLine)) {
            std::cerr << "FAIL pinned en-passant repetition setup at " << uci << '\n';
            return 1;
        }
    }
    if (pinnedEp.repetitionCount() != 2) {
        std::cerr << "FAIL pinned en-passant right changed repetition identity\n";
        return 1;
    }
    std::cout << "PASS pinned en-passant right ignored for repetition\n";

    Position sameColorBishops("4k3/8/8/8/8/4B3/8/2B1K3 w - - 0 1");
    Position oppositeColorBishops("4k3/8/8/8/4B3/8/8/2B1K3 w - - 0 1");
    if (!sameColorBishops.isInsufficientMaterial() || oppositeColorBishops.isInsufficientMaterial()) {
        std::cerr << "FAIL bishop-only insufficient-material square-color test\n";
        return 1;
    }
    std::cout << "PASS bishop-only material test for same and opposite square colors\n";

    Position quietPromotion("7k/4P3/8/8/8/8/8/K7 w - - 0 1");
    const auto tacticalMoves = quietPromotion.pseudoMoves(true);
    for (std::uint8_t promotion = 2; promotion <= 5; ++promotion) {
        const bool found = std::any_of(tacticalMoves.begin(), tacticalMoves.end(), [&](const Move& move) {
            return move.from == 52 && move.to == 60 && move.promotion == promotion;
        });
        if (!found) {
            std::cerr << "FAIL quiet promotion missing from capture-only move list\n";
            return 1;
        }
    }
    std::cout << "PASS quiet queen/rook/bishop/knight promotions included in tactical move list\n";

    Position preserved(start);
    const std::string originalFen = preserved.fen();
    const auto originalHash = preserved.hash();
    std::string fenError;
    if (preserved.setFen("not a FEN", &fenError) || preserved.fen() != originalFen || preserved.hash() != originalHash) {
        std::cerr << "FAIL invalid FEN changed the existing position\n";
        return 1;
    }
    std::cout << "PASS invalid FEN leaves the existing position unchanged\n";
    if (preserved.setFen("4k3/8/8/3p4/8/8/8/4K3 w - a1 0 1", &fenError)
        || preserved.fen() != originalFen || preserved.hash() != originalHash) {
        std::cerr << "FAIL malformed en-passant FEN changed the existing position\n";
        return 1;
    }
    if (preserved.isLegalMove(Move{})) {
        std::cerr << "FAIL null/empty move accepted as legal\n";
        return 1;
    }
    std::cout << "PASS malformed en-passant FEN and empty moves rejected\n";

    Position missingCastleRook("4k3/8/8/8/8/8/8/4K3 w K - 0 1");
    const std::string noRookFen = missingCastleRook.fen();
    const std::uint64_t noRookHash = missingCastleRook.hash();
    bool invalidCastleRejected = false;
    try {
        (void)missingCastleRook.makeMove(Move{4, 6, 0, 4});
    } catch (const std::invalid_argument&) {
        invalidCastleRejected = true;
    }
    if (!invalidCastleRejected || missingCastleRook.fen() != noRookFen || missingCastleRook.hash() != noRookHash) {
        std::cerr << "FAIL castling with a missing rook was not rejected before state mutation\n";
        return 1;
    }
    std::cout << "PASS malformed castling rejected before position mutation\n";

    Position walk(start);
    struct PlayedMove { Move move; Position::Undo undo; };
    std::vector<PlayedMove> played;
    std::uint64_t randomState = 0x4d595df4d0f33173ULL;
    for (int ply = 0; ply < 120; ++ply) {
        auto legal = walk.legalMoves();
        if (legal.empty()) break;
        randomState ^= randomState << 13;
        randomState ^= randomState >> 7;
        randomState ^= randomState << 17;
        const Move move = legal[randomState % legal.size()];
        const auto undoMove = walk.makeMove(move);
        played.push_back({move, undoMove});
        Position rebuilt(walk.fen());
        if (walk.hash() != rebuilt.hash() || walk.pawnHash() != rebuilt.pawnHash()) {
            std::cerr << "FAIL incremental Zobrist key mismatch after " << ply + 1 << " plies\n";
            return 1;
        }
    }
    for (auto it = played.rbegin(); it != played.rend(); ++it) {
        walk.unmakeMove(it->move, it->undo);
        Position rebuilt(walk.fen());
        if (walk.hash() != rebuilt.hash() || walk.pawnHash() != rebuilt.pawnHash()) {
            std::cerr << "FAIL incremental Zobrist restoration mismatch while unmaking\n";
            return 1;
        }
    }
    std::cout << "PASS incremental full/pawn Zobrist keys across deterministic play and undo\n";
    return 0;
}
