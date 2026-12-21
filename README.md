# Chess Move Helper

A browser chess board with the Stockfish engine. Pick your color, enter the moves of your game (both sides), and it shows the best move for your color, the evaluation, and the top 3 engine lines.

Joining mid-game? Use **📷 From picture** with a screenshot of the board (Chess.com, Lichess, other apps) and the app reads the position, learning your piece style from any fixes you make. Or use **Set up position** to copy the board (or paste a PGN/FEN) and start from there.

Includes **Game review**: every move rated (best, excellent, good, inaccuracy, mistake, miss, blunder…) with accuracy and an eval graph. Your game is saved in the browser, so a refresh doesn't lose it.

Runs entirely in the browser — no server needed. Hosted on GitHub Pages.

## Engine

Uses [Stockfish.js](https://github.com/nmrugg/stockfish.js) 18 lite (GPLv3, see `engine/Copying.txt`), built from [Stockfish](https://github.com/official-stockfish/Stockfish).
