#include "v32_engine.hpp"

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
    return 0;
}
