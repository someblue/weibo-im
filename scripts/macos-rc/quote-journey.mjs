// Stringified only into the synthetic hidden host. The packaged page handles every
// lookup, scroll and search. Only the upstream DM history in mock-upstream.cjs is fake.
export async function quoteJourney(probe, latest, firstOnly) {
  const check = value => { if (!value) throw Error("Unexpected offline DM state"); };
  const byId = id => document.querySelector('[data-testid="' + id + '"]');
  const log = () => document.querySelector('[role="log"]');
  const row = id => byId("message-" + id);
  const rows = () => Array.from(log().querySelectorAll("[data-message-kind]"), el => el.dataset.testid);
  const button = text => [...document.querySelectorAll("button")].find(item => item.textContent.trim() === text);
  const offset = id => row(id).getBoundingClientRect().top - log().getBoundingClientRect().top;
  const visible = id => row(id) && offset(id) >= 0 && offset(id) + row(id).getBoundingClientRect().height <= log().clientHeight;
  const highlighted = id => visible(id) && row(id).querySelector('[data-slot="message-bubble"].ring-highlight');
  async function until(predicate) {
    const end = Date.now() + 12000;
    while (!predicate()) {
      check(Date.now() < end);
      // Background WebKit timers may be throttled. Prefer a real DOM change,
      // retaining the timer for scroll-only changes and the deadline.
      await new Promise(resolve => {
        const observer = new MutationObserver(wake);
        const timer = setTimeout(wake, 100);
        function wake() {
          observer.disconnect();
          clearTimeout(timer);
          resolve();
        }
        observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      });
    }
  }
  const expected = skip => Array.from({ length: 23 }, (_, i) => i + 1)
    .filter(id => !skip.includes(id)).map(id => "message-" + id).join(",");
  async function checkSearch(found) {
    byId("message-search-toggle").click();
    await until(() => byId("message-search-input"));
    for (const id of [14, 9, 12]) {
      const input = byId("message-search-input");
      const text = "offline-row-" + id + ".";
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await until(() => input.value === text && byId("message-search-results") &&
        byId("message-search").getAttribute("aria-busy") === "false" &&
        (found.includes(id) ? byId("message-search-result")?.textContent.includes(text) :
          byId("message-search-results").textContent.includes("没有匹配项")));
      check(document.querySelectorAll('[data-testid="message-search-result"]').length === (found.includes(id) ? 1 : 0));
    }
    byId("message-search-toggle").click();
    await until(() => !byId("message-search-input"));
  }
  await until(() => visible(23));
  check(byId("message-pane").dataset.conversationKey === "dm:22" && !document.querySelector("form"));
  check(rows().join(",") === expected([9, 12, 14, 16]));
  await checkSearch([]);
  await until(() => visible(23));
  const start = offset(23);
  row(23).querySelector('[title="定位原消息"]').click();
  await until(() => highlighted(14));
  check(row(12) && !!row(9) === !probe);
  const middle = offset(14);
  if (!firstOnly) {
    row(14).querySelector('[title="定位原消息"]').click();
    await until(() => highlighted(9));
    check(row(12));
  }
  if (latest) {
    button("回到最新").click();
  } else {
    if (!firstOnly) {
      button("返回引用处").click();
      await until(() => highlighted(14) && Math.abs(offset(14) - middle) <= 1);
    }
    button("返回引用处").click();
  }
  await until(() => visible(23) && !button("返回引用处"));
  check(Math.abs(offset(23) - start) <= 1);
  if (latest) check(Math.abs(log().scrollHeight - log().scrollTop - log().clientHeight) <= 1);
  // The unclicked neighbour (12) from the exact read must not leak into the live tail.
  check(rows().join(",") === expected(firstOnly ? [9, 12, 16] : [12, 16]));
  await checkSearch(firstOnly ? [14] : [14, 9]);
}
