// The picture beside the sign-up form: one planned school week, so someone new
// sees what they are signing up for. It is the homepage's example, Sam's week,
// which the real planner worked out (src/site/evening.js), written here as text
// so it is sharp, follows the theme and loads with the page.
// scripts/prelaunch_check.py fails if a line here is not in index.html.

import { esc } from '../ui.js';

// Day, then each block: its kind (a colour), what, when, and how long.
const WEEK = [
  ['Monday', [['activity', 'Basketball practice', '3:30pm', '2h'], ['work', 'Calculus problem set 4.2', '5:30pm', '1h']]],
  ['Tuesday', [['activity', 'College essay', '3:20pm', '45m'], ['work', 'Study for Spanish test', '4:15pm', '25m']]],
  ['Wednesday', [['activity', 'Basketball practice', '3:30pm', '2h'], ['work', 'Study for Spanish test', '5:30pm', '20m'], ['work', 'Robotics build log', '6pm', '40m']]],
  ['Thursday', [['event', 'Robotics meeting', '3:30pm', '1h 30m'], ['work', 'Robotics build log', '5pm', '20m']]],
  ['Friday', [['activity', 'College essay', '3:20pm', '45m']]]
];

/** Sam's planned week, as markup. `demoUrl` adds a link to the sample week. */
export function startArt({ demoUrl = '' } = {}) {
  return `<figure class="start-art">
    <figcaption><b>A week Cadence planned</b> for Sam, a made-up student with practice, a Spanish test and college essays.</figcaption>
    <ol>${WEEK.map(([day, blocks]) => `<li><h2>${day}</h2>
      <ol>${blocks.map(([kind, what, at, long]) => `<li class="k-${kind}"><span class="sa-time">${at}</span><span class="sa-what">${esc(what)}</span><span class="sa-len">${long}</span></li>`).join('')}</ol></li>`).join('')}</ol>
    ${demoUrl ? `<a class="btn soft" href="${esc(demoUrl)}">Try a sample week</a>` : ''}
  </figure>`;
}
