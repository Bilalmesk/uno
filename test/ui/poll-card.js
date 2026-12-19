const puppeteer = require('puppeteer-core');

// A poll is a message you read and answer. The core keeps the question, the
// answers and the votes in media_json, and this checks what the card does with
// them: the question, one bar per answer with percentages that add up to 100,
// the chosen answer marked, a closed poll that cannot be answered, one vote in
// flight per message so a double click sends once, and a second click on the
// chosen answer retracting it.
//
//   node test/ui/poll-card.js [url]
//
// Runs against the stub's app-polls mode, the way dice-values.js runs against
// app-dice.
const URL = process.argv[2] || 'http://127.0.0.1:8946/#peer=user:1';
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const votes = (page) => page.evaluate(async () => (await (await fetch('/test/votes')).json()).votes);

const cardAt = (page, index) => page.evaluate((i) => {
  const el = document.querySelectorAll('.poll-card')[i];
  if (!el) return null;
  return {
    question: el.querySelector('.poll-question')?.textContent || '',
    closed: el.classList.contains('closed'),
    meta: el.querySelector('.poll-meta')?.textContent || '',
    answers: [...el.querySelectorAll('.poll-answer')].map((row) => ({
      label: row.querySelector('.poll-label')?.textContent || '',
      pct: row.querySelector('.poll-pct')?.textContent || '',
      voters: row.querySelector('.poll-voters')?.textContent || '',
      chosen: row.classList.contains('chosen'),
      locked: row.getAttribute('aria-disabled') === 'true',
      option: row.dataset.pollOption,
      control: row.querySelector('[data-poll-vote]')?.dataset.pollVote || '',
      marks: [...row.querySelectorAll('.poll-mark')].map((m) => m.getAttribute('aria-label')),
    })),
  };
}, index);

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.bubble .poll-card');
    await sleep(500);

    const open = await cardAt(page, 0);
    check('a poll draws its question', open && open.question === 'Where do we eat?', open && open.question);
    check('every answer is drawn', open && open.answers.length === 4, open && String(open.answers.length));
    check('four equal answers read 25% each, by largest remainder',
      open && open.answers.map((a) => a.pct).join(',') === '25%,25%,25%,25%',
      open && open.answers.map((a) => a.pct).join(','));
    check('the percentages add up to 100',
      open && open.answers.reduce((n, a) => n + parseInt(a.pct, 10), 0) === 100,
      open && String(open.answers.reduce((n, a) => n + parseInt(a.pct, 10), 0)));
    check('each answer shows its voter count',
      open && open.answers.map((a) => a.voters).join(',') === '1,1,1,1',
      open && open.answers.map((a) => a.voters).join(','));
    check('an anonymous poll says so and counts its votes',
      open && /4/.test(open.meta) && /Anonymous/i.test(open.meta), open && open.meta);
    check('nothing is marked before a vote', open && open.answers.every((a) => !a.chosen && a.marks.length === 0),
      open && JSON.stringify(open.answers.map((a) => a.marks)));

    // Three equal answers: floor alone loses a point, largest remainder does not.
    const thirds = await cardAt(page, 3);
    const thirdsPct = thirds ? thirds.answers.map((a) => parseInt(a.pct, 10)) : [];
    check('three equal answers still add up to 100',
      thirdsPct.length === 3 && thirdsPct.reduce((a, b) => a + b, 0) === 100, JSON.stringify(thirdsPct));
    check('the missing point goes to one answer, not lost to rounding',
      JSON.stringify([...thirdsPct].sort((a, b) => b - a)) === JSON.stringify([34, 33, 33]), JSON.stringify(thirdsPct));

    // A click votes; a second click while that vote is in flight is refused.
    const option = open.answers[1].option;
    await page.click(`.poll-card[data-poll-id="9001"] .poll-vote[data-poll-vote="${option}"]`);
    await page.click(`.poll-card[data-poll-id="9001"] .poll-vote[data-poll-vote="${option}"]`).catch(() => {});
    await sleep(700);
    const sent = await votes(page);
    check('a double click sends exactly one vote', sent.length === 1, JSON.stringify(sent));
    check('the vote carries the peer, the message and the option token, not an index',
      sent[0] && sent[0].peer === 'user:1' && sent[0].msg_id === 810
      && Array.isArray(sent[0].options) && sent[0].options.length === 1 && sent[0].options[0] === option,
      JSON.stringify(sent[0]));
    const afterVote = await cardAt(page, 0);
    check('the chosen answer is marked after the vote',
      afterVote && afterVote.answers.filter((a) => a.chosen).length === 1 && afterVote.answers[1].chosen,
      afterVote && JSON.stringify(afterVote.answers.map((a) => a.chosen)));

    // An answer already chosen is marked, and clicking it retracts.
    const chosen = await cardAt(page, 1);
    check('an already chosen answer is marked, and only it',
      chosen && chosen.answers[0].chosen && chosen.answers.filter((a) => a.chosen).length === 1,
      chosen && JSON.stringify(chosen.answers.map((a) => a.chosen)));
    check('a public poll says so', chosen && /Public/i.test(chosen.meta), chosen && chosen.meta);
    await page.click(`.poll-card[data-poll-id="9003"] .poll-vote[data-poll-vote="${chosen.answers[0].option}"]`);
    await sleep(700);
    const afterRetract = await votes(page);
    check('clicking the chosen answer retracts with an empty option list',
      afterRetract.length === 2 && Array.isArray(afterRetract[1].options) && afterRetract[1].options.length === 0,
      JSON.stringify(afterRetract[afterRetract.length - 1]));
    const retracted = await cardAt(page, 1);
    check('the mark clears once the vote is retracted',
      retracted && retracted.answers.every((a) => !a.chosen),
      retracted && JSON.stringify(retracted.answers.map((a) => a.chosen)));

    // A closed poll is readable and dead.
    const closed = await cardAt(page, 2);
    check('a closed poll says it is closed', closed && closed.closed && /Closed/i.test(closed.meta), closed && closed.meta);
    check('a closed poll disables every answer',
      closed && closed.answers.every((a) => a.locked), closed && JSON.stringify(closed.answers.map((a) => a.locked)));
    const beforeClosed = (await votes(page)).length;
    await page.click('.poll-card[data-poll-id="9002"] .poll-vote[data-poll-option]', { force: true }).catch(() => {});
    await sleep(500);
    check('clicking a closed poll sends nothing', (await votes(page)).length === beforeClosed,
      String((await votes(page)).length - beforeClosed));

    // A quiz and a multiple-choice poll are drawn and left alone: no control.
    const quiz = await cardAt(page, 4);
    check('a quiz is drawn but has no vote control',
      quiz && /Quiz/i.test(quiz.meta) && /Display only/i.test(quiz.meta) && quiz.answers.every((a) => !a.control),
      quiz && `${quiz.meta} :: ${JSON.stringify(quiz.answers.map((a) => a.control))}`);
    const multi = await cardAt(page, 5);
    check('a multiple-choice poll is drawn but has no vote control',
      multi && /Multiple answers/i.test(multi.meta) && multi.answers.every((a) => !a.control),
      multi && `${multi.meta} :: ${JSON.stringify(multi.answers.map((a) => a.control))}`);

    // A partial result omits the account's own answer: nothing is marked, and
    // the card does not claim the account has voted.
    const partial = await cardAt(page, 6);
    check('a partial result marks no answer as chosen',
      partial && partial.answers.every((a) => !a.chosen && a.marks.length === 0),
      partial && JSON.stringify(partial.answers.map((a) => a.chosen)));
    check('a partial result says the results are partial and still allows a vote',
      partial && /Partial results/i.test(partial.meta) && partial.answers.every((a) => a.control),
      partial && `${partial.meta} :: ${JSON.stringify(partial.answers.map((a) => a.control))}`);

    // A link inside an answer navigates; it must not vote.
    const beforeLink = (await votes(page)).length;
    const linkCard = await cardAt(page, 7);
    check('an answer with a link is drawn with the link', linkCard && linkCard.answers[0].label === 'https://core.telegram.org/api/poll',
      linkCard && linkCard.answers[0].label);
    const clicked = await page.evaluate(() => {
      const a = document.querySelector('.poll-card[data-poll-id="9008"] .poll-label a');
      if (!a) return 'no link';
      a.click();
      return a.getAttribute('href') || 'no href';
    });
    await sleep(400);
    check('clicking a link inside an answer does not vote',
      (await votes(page)).length === beforeLink, `${clicked} :: ${(await votes(page)).length - beforeLink}`);

    const noRevote = await cardAt(page, 8);
    check('a no-revote poll with a full empty result still offers its first vote',
      noRevote && noRevote.answers.every((a) => a.control !== ''),
      noRevote && JSON.stringify(noRevote.answers.map((a) => a.control)));
    const noRevotePartial = await cardAt(page, 9);
    check('a no-revote poll whose result is partial offers no control',
      noRevotePartial && noRevotePartial.answers.every((a) => a.control === ''),
      noRevotePartial && JSON.stringify(noRevotePartial.answers.map((a) => a.control)));
    check('a partial no-revote poll says the results are partial',
      noRevotePartial && /Partial/i.test(noRevotePartial.meta), noRevotePartial && noRevotePartial.meta);
    const restricted = await cardAt(page, 10);
    check('a subscribers-only poll is drawn but has no vote control',
      restricted && restricted.answers.length === 2 && restricted.answers.every((a) => a.control === ''),
      restricted && JSON.stringify(restricted.answers.map((a) => a.control)));
    check('a subscribers-only poll says it is display only',
      restricted && /Display only/i.test(restricted.meta), restricted && restricted.meta);
    const partialChosen = await cardAt(page, 11);
    check('a partial result that marks the account answer still draws the vote',
      partialChosen && partialChosen.answers.filter((a) => a.chosen).length === 1,
      partialChosen && JSON.stringify(partialChosen.answers.map((a) => a.chosen)));
    // A quiz the account has answered: the right answer and the wrong one are
    // both marked, and they are told apart. Nothing else in this file asserts
    // the quiz marks, so the code path that draws them had no row at all.
    const answeredQuiz = await cardAt(page, 12);
    const wrong = answeredQuiz && answeredQuiz.answers.find((a) => a.label === 'Tuesday');
    const right = answeredQuiz && answeredQuiz.answers.find((a) => a.label === 'Green');
    check('an answered quiz marks the answer this account picked',
      wrong && wrong.chosen && wrong.marks.includes('Your answer'), JSON.stringify(wrong));
    check('an answered quiz marks the answer it picked as wrong',
      wrong && wrong.marks.includes('Wrong answer'), JSON.stringify(wrong && wrong.marks));
    check('an answered quiz marks the right answer as right',
      right && right.marks.includes('Correct answer'), JSON.stringify(right && right.marks));
    check('the right answer is not marked as the account answer',
      right && !right.chosen && !right.marks.includes('Your answer'), JSON.stringify(right));

    // Telegram's "hide results until the poll closes": an open poll with the
    // flag says the results are hidden instead of reading as zero votes, and
    // draws no percentages or voter counts; once closed, the counts appear.
    const hiddenOpen = await cardAt(page, 13);
    check('a poll with hidden results says they are hidden, not zero votes',
      hiddenOpen && /Results hidden until closed/i.test(hiddenOpen.meta) && !/\b0 votes\b/.test(hiddenOpen.meta),
      hiddenOpen && hiddenOpen.meta);
    check('a poll with hidden results draws no percentages or voter counts',
      hiddenOpen && hiddenOpen.answers.every((a) => a.pct === '' && a.voters === ''),
      hiddenOpen && JSON.stringify(hiddenOpen.answers.map((a) => [a.pct, a.voters])));
    check('a poll with hidden results still offers a vote',
      hiddenOpen && hiddenOpen.answers.every((a) => a.control !== ''),
      hiddenOpen && JSON.stringify(hiddenOpen.answers.map((a) => a.control)));
    const hiddenClosed = await cardAt(page, 14);
    check('a closed poll reveals its hidden results',
      hiddenClosed && /7/.test(hiddenClosed.meta) && hiddenClosed.answers.map((a) => a.voters).join(',') === '5,2',
      hiddenClosed && `${hiddenClosed.meta} :: ${JSON.stringify(hiddenClosed.answers.map((a) => a.voters))}`);

    // A poll Telegram named and never sent the body for: the sentence has to say
    // what it was, and no card may be built out of nothing. Nothing asserted
    // this after the poll fallback was removed.
    const emptyPoll = await page.evaluate(() => {
      const el = document.querySelector('.msg[data-id="823"]');
      if (!el) return null;
      return {
        label: el.querySelector('.missing-label')?.textContent || '',
        cards: el.querySelectorAll('.poll-card').length,
        options: el.querySelectorAll('.poll-option, .poll-answer').length,
      };
    });
    check('a poll whose body never arrived says what it was',
      emptyPoll && /Poll/.test(emptyPoll.label) && /cannot show/.test(emptyPoll.label), JSON.stringify(emptyPoll));
    check('a poll whose body never arrived draws no card and no answers',
      emptyPoll && emptyPoll.cards === 0 && emptyPoll.options === 0, JSON.stringify(emptyPoll));

    // Arabic. The poll card is drawn from the same strings the rest of the
    // interface uses, and nothing here asserted that: the two Arabic poll rows
    // went with the renderer that was deleted, so the card could have been left
    // half-translated with every suite green.
    await page.evaluate(() => { localStorage.setItem('uno-lang', 'ar'); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.bubble .poll-card');
    await sleep(500);
    const arOpen = await cardAt(page, 0);
    const arAnswered = await cardAt(page, 12);
    const arRight = arAnswered && arAnswered.answers.find((a) => a.marks.includes('الإجابة الصحيحة'));
    const arWrong = arAnswered && arAnswered.answers.find((a) => a.marks.includes('إجابة خاطئة'));
    const arEmpty = await page.evaluate(() => document.querySelector('.msg[data-id="823"] .missing-label')?.textContent || '');
    check('the poll card is in Arabic', arOpen && /صوت|أصوات/.test(arOpen.meta) && /مجهول|علني/.test(arOpen.meta), arOpen && arOpen.meta);
    check('the answer marker is Arabic',
      arAnswered && arAnswered.answers.some((a) => a.marks.includes('إجابتك')), arAnswered && JSON.stringify(arAnswered.answers.map((a) => a.marks)));
    check('the right and wrong marks are Arabic', !!arRight && !!arWrong,
      JSON.stringify(arAnswered && arAnswered.answers.map((a) => a.marks)));
    check('a poll with no body says so in Arabic', /استطلاع/.test(arEmpty), arEmpty);
    await page.evaluate(() => { localStorage.removeItem('uno-lang'); });

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok);
  results.forEach((r) => console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`));
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
