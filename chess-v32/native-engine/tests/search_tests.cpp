#include "v32_engine.hpp"

#include <array>
#include <cstdlib>
#include <iostream>

using namespace v32;

int main() {
    Engine engine(16);
    Position start;
    SearchLimits limits;
    limits.depth = 7;
    const SearchResult opening = engine.search(start, limits);
    if (!opening.hasMove || !start.isLegalMove(opening.bestMove) || opening.depth != 7 || opening.nodes == 0) {
        std::cerr << "FAIL opening search returned an invalid or incomplete result\n";
        return 1;
    }
    std::cout << "PASS opening search: " << Position::moveToUci(opening.bestMove)
              << " depth " << opening.depth << " nodes " << opening.nodes << '\n';

    // White has a forced mate in one: Qg7#.
    Position mateInOne("7k/6pp/5K1Q/8/8/8/8/8 w - - 0 1");
    engine.clearHash();
    limits.depth = 5;
    const SearchResult mate = engine.search(mateInOne, limits);
    const std::string move = mate.hasMove ? Position::moveToUci(mate.bestMove) : "0000";
    if (!mate.hasMove || move != "h6g7" || mate.score < MATE_SCORE - 3) {
        std::cerr << "FAIL mate-in-one search: move=" << move << " score=" << mate.score << '\n';
        return 1;
    }
    std::cout << "PASS mate in one: " << move << " score " << mate.score << '\n';

    // Bishops confined to the same square color cannot produce checkmate.
    const std::string sameColorFen = "5b1k/8/8/8/8/8/8/K1B5 w - - 0 1";
    Position sameColorBishops(sameColorFen);
    if (sameColorBishops.fen() != sameColorFen || !sameColorBishops.isInsufficientMaterial()) {
        std::cerr << "FAIL same-color bishops should be insufficient material\n";
        return 1;
    }
    std::cout << "PASS same-color bishops are insufficient material\n";

    // Opposite-colored bishops can still produce checkmate, so they are not dead material.
    const std::string oppositeColorFen = "7k/5b2/8/8/8/8/8/K1B5 w - - 0 1";
    Position oppositeColorBishops(oppositeColorFen);
    if (oppositeColorBishops.fen() != oppositeColorFen || oppositeColorBishops.isInsufficientMaterial()) {
        std::cerr << "FAIL opposite-color bishops are not insufficient material\n";
        return 1;
    }
    std::cout << "PASS opposite-color bishops are not insufficient material\n";

    // A rejected FEN must leave the live position, hash, and repetition history intact.
    Position preserved;
    bool foundOpeningMove = false;
    for (const Move& candidate : preserved.legalMoves()) {
        if (Position::moveToUci(candidate) == "e2e4") {
            preserved.makeMove(candidate);
            foundOpeningMove = true;
            break;
        }
    }
    if (!foundOpeningMove) {
        std::cerr << "FAIL could not prepare FEN rollback test position\n";
        return 1;
    }
    const std::string preservedFen = preserved.fen();
    const std::uint64_t preservedHash = preserved.hash();
    const int preservedRepetitions = preserved.repetitionCount();
    const std::array<const char*, 5> invalidFens{
        "4k3/8/8/8/8/8/8/4K3 x - - 0 1",
        "4k3/8/8/8/8/8/8/4K3 w - - invalid 1",
        "4k3/8/8/8/8/8/8/4K3 w - - 12oops 1",
        "4k3/8/8/8/8/8/8/4K3 w - - 0 0",
        "8/8/8/8/8/8/8/4K3 w - - 0 1"
    };
    for (const char* invalidFen : invalidFens) {
        std::string error;
        if (preserved.setFen(invalidFen, &error) || error.empty()
            || preserved.fen() != preservedFen || preserved.hash() != preservedHash
            || preserved.repetitionCount() != preservedRepetitions) {
            std::cerr << "FAIL invalid FEN changed the previous position: " << invalidFen << '\n';
            return 1;
        }
    }
    std::cout << "PASS invalid FEN preserves the previous position and history\n";


    // isLegalMove accepts canonical coordinates, rejects impossible moves,
    // and never indexes the board using caller-supplied out-of-range squares.
    Position moveValidation;
    const std::string moveValidationFen = moveValidation.fen();
    const std::uint64_t moveValidationHash = moveValidation.hash();
    const Move coordinateOnlyE2E4{12, 28, 0, 0};
    const Move impossibleE2E5{12, 36, 0, 0};
    const Move fromEmptySquare{20, 28, 0, 0};
    const Move outOfRangeSquare{255, 28, 0, 0};
    if (!moveValidation.isLegalMove(coordinateOnlyE2E4)
        || moveValidation.isLegalMove(impossibleE2E5)
        || moveValidation.isLegalMove(fromEmptySquare)
        || moveValidation.isLegalMove(outOfRangeSquare)
        || moveValidation.fen() != moveValidationFen
        || moveValidation.hash() != moveValidationHash) {
        std::cerr << "FAIL isLegalMove did not validate and preserve an input move\\n";
        return 1;
    }
    std::cout << "PASS isLegalMove validates input moves safely\\n";

    return 0;
}
