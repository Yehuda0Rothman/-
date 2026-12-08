#include "v32_engine.hpp"

#include <algorithm>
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
    const std::array<const char*, 12> invalidFens{
        "4k3/8/8/8/8/8/8/4K3 x - - 0 1",
        "4k3/8/8/8/8/8/8/4K3 w - - invalid 1",
        "4k3/8/8/8/8/8/8/4K3 w - - 12oops 1",
        "4k3/8/8/8/8/8/8/4K3 w - - 0 0",
        "8/8/8/8/8/8/8/4K3 w - - 0 1",
        "4k3/8/8/8/8/8/8/4K3 w - - 0 1 extra",
        "4k3/44/8/8/8/8/8/4K3 w - - 0 1",
        "4k3/8/8/4p3/8/8/8/4K3 w - e4 0 1",
        "4k3/8/8/3Pn3/8/8/8/4K3 w - e6 0 1",
        "4k3/8/8/3P4/8/8/8/4K3 w - e6 0 1",
        "4k3/8/4P3/3Pp3/8/8/8/4K3 w - e6 0 1",
        "4k3/4r3/8/3Pp3/8/8/8/4K3 w - e6 0 1"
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

    // A double-pawn FEN target is valid even when no enemy pawn can capture.
    const std::string noCaptureEpFen = "4k3/8/8/4p3/8/8/8/4K3 w - e6 0 1";
    Position noCaptureEp;
    std::string epError;
    if (!noCaptureEp.setFen(noCaptureEpFen, &epError) || noCaptureEp.fen() != noCaptureEpFen) {
        std::cerr << "FAIL valid en-passant target without an available capture: " << epError << '\n';
        return 1;
    }

    // When a capturing pawn exists, en-passant removes only the just-advanced pawn.
    const std::string captureEpFen = "4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 1";
    Position captureEp(captureEpFen);
    const auto epMoves = captureEp.legalMoves();
    const auto epMove = std::find_if(epMoves.begin(), epMoves.end(), [](const Move& candidate) {
        return Position::moveToUci(candidate) == "d5e6";
    });
    if (epMove == epMoves.end()) {
        std::cerr << "FAIL valid en-passant capture was not generated\n";
        return 1;
    }
    const Position::Undo epUndo = captureEp.makeMove(*epMove);
    const std::string afterEpFen = "4k3/8/4P3/8/8/8/8/4K3 b - - 0 1";
    if (captureEp.fen() != afterEpFen) {
        std::cerr << "FAIL en-passant capture produced the wrong position: " << captureEp.fen() << '\n';
        return 1;
    }
    captureEp.unmakeMove(*epMove, epUndo);
    if (captureEp.fen() != captureEpFen) {
        std::cerr << "FAIL en-passant undo did not restore the original position\n";
        return 1;
    }
    std::cout << "PASS FEN en-passant validation and legal capture\n";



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
        std::cerr << "FAIL isLegalMove did not validate and preserve an input move\n";
        return 1;
    }
    std::cout << "PASS isLegalMove validates input moves safely\n";


    // UCI promotion suffixes must be one of q/r/b/n; an unknown suffix
    // must not silently turn an ordinary move into a valid four-character move.
    bool parseOk = false;
    const Move regularUci = Position::parseUciMove("e2e4", start, &parseOk);
    if (!parseOk || Position::moveToUci(regularUci) != "e2e4") {
        std::cerr << "FAIL valid ordinary UCI move was rejected\n";
        return 1;
    }
    parseOk = true;
    Position::parseUciMove("e2e4x", start, &parseOk);
    if (parseOk) {
        std::cerr << "FAIL invalid suffix was accepted on an ordinary UCI move\n";
        return 1;
    }

    Position promotionPosition("4k3/P7/8/8/8/8/8/4K3 w - - 0 1");
    const Move validPromotion = Position::parseUciMove("a7a8q", promotionPosition, &parseOk);
    if (!parseOk || Position::moveToUci(validPromotion) != "a7a8q") {
        std::cerr << "FAIL valid UCI promotion was rejected\n";
        return 1;
    }
    parseOk = true;
    Position::parseUciMove("a7a8x", promotionPosition, &parseOk);
    if (parseOk) {
        std::cerr << "FAIL invalid suffix was accepted on a promotion UCI move\n";
        return 1;
    }
    parseOk = true;
    Position::parseUciMove("a7a8", promotionPosition, &parseOk);
    if (parseOk) {
        std::cerr << "FAIL promotion without a suffix was accepted\n";
        return 1;
    }
    std::cout << "PASS UCI parser rejects invalid promotion suffixes\n";

    return 0;
}
