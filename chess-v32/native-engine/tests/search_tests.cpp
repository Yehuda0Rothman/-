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

    // Identical boards with different halfmove clocks must not share TT scores.
    engine.clearHash();
    Position nearFiftyMoveDraw("7k/8/8/8/8/8/R7/K7 w - - 99 1");
    const SearchResult drawAtNinetyNine = engine.search(nearFiftyMoveDraw, limits);
    if (drawAtNinetyNine.score != 0) {
        std::cerr << "FAIL halfmove-99 position should see the 50-move draw after any quiet move\n";
        return 1;
    }

    Position freshClock("7k/8/8/8/8/8/R7/K7 w - - 0 1");
    if (nearFiftyMoveDraw.hash() == freshClock.hash()) {
        std::cerr << "FAIL TT position hash ignores the halfmove clock\n";
        return 1;
    }
    const SearchResult reusedHashResult = engine.search(freshClock, limits);
    Engine cleanEngine(16);
    const SearchResult cleanHashResult = cleanEngine.search(freshClock, limits);
    if (cleanHashResult.score <= 100 || reusedHashResult.score != cleanHashResult.score
        || !(reusedHashResult.bestMove == cleanHashResult.bestMove)) {
        std::cerr << "FAIL transposition table leaked a score across different halfmove clocks\n";
        return 1;
    }
    std::cout << "PASS TT distinguishes halfmove clocks and avoids 50-move score leakage\n";

    // ucinewgame must clear all learned move-ordering state, not only the TT.
    Engine resetEngine(16);
    Position trainingPosition("7k/6pp/5K1Q/8/8/8/8/8 w - - 0 1");
    (void)resetEngine.search(trainingPosition, limits);
    resetEngine.newGame();
    Position resetStart;
    const SearchResult afterNewGame = resetEngine.search(resetStart, limits);
    Engine cleanAfterNewGame(16);
    const SearchResult cleanStart = cleanAfterNewGame.search(start, limits);
    if (afterNewGame.score != cleanStart.score || !(afterNewGame.bestMove == cleanStart.bestMove)) {
        std::cerr << "FAIL newGame left learned search state from the previous game\\n";
        return 1;
    }
    std::cout << "PASS newGame clears hash and all learned search histories\\n";
    return 0;
}
