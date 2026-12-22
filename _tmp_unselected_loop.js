const { goToInbox, closeExtraGmailPages, setProtectedTargetLookup } = require("./lib/gmail");

function fakePage(id, url) {
  const page = {
    id,
    location: url,
    closed: false,
    gotos: [],
    target() { return { _targetId: id, url: () => page.location }; },
    url() { return page.location; },
    on() {},
    off() {},
    async goto(target) {
      page.gotos.push(String(target));
      page.location = String(target).replace("?compose=new", "");
    },
    async close() { page.closed = true; },
    async bringToFront() {},
    isClosed() { return page.closed; },
  };
  return page;
}

function makeBrowser(operating, extras) {
  const pages = [operating, ...extras];
  const realBrowser = {
    async pages() { return pages.filter((p) => !p.closed); },
  };
  return {
    pages,
    scoped: {
      preservePage: true,
      realBrowser,
      async pages() { return operating.closed ? [] : [operating]; },
      async newPage() { return operating; },
    },
  };
}

function inboxIndex(url) {
  const match = String(url || "").match(/\/mail\/u\/(\d+)/);
  return match ? Number(match[1]) : null;
}

async function openLikeSend(scoped, operating, index) {
  const all = await scoped.realBrowser.pages();
  const scopedPages = await scoped.pages();
  let page = scopedPages.find((p) => inboxIndex(p.url()) === index)
    || all.find((p) => inboxIndex(p.url()) === index)
    || scopedPages.find((p) => /mail\.google\.com\/mail/i.test(p.url()))
    || operating;
  const opened = await goToInbox(page, index, 6000, { browser: scoped });
  if (opened) page = opened;
  await closeExtraGmailPages(scoped, page);
  return page;
}

(async () => {
  {
    const op = fakePage("op", "https://mail.google.com/mail/u/0/#inbox");
    const extra = fakePage("u1", "https://mail.google.com/mail/u/1/#inbox");
    const { scoped, pages } = makeBrowser(op, [extra]);
    setProtectedTargetLookup(() => ["op"]);
    const page = await openLikeSend(scoped, op, 2);
    console.log("case1", page.id, page.url(), "closed", pages.map((p) => `${p.id}:${p.closed}:${p.url()}`).join(" | "), "gotos", op.gotos.length);
  }

  {
    const op = fakePage("op", "https://mail.google.com/mail/u/0/#inbox");
    op.goto = async function goto(target) {
      this.gotos.push(String(target));
      this.location = "https://mail.google.com/mail/u/0/#inbox";
    };
    const extra = fakePage("u1", "https://mail.google.com/mail/u/1/#inbox");
    const { scoped } = makeBrowser(op, [extra]);
    setProtectedTargetLookup(() => ["op"]);
    const started = Date.now();
    try {
      await openLikeSend(scoped, op, 2);
      console.log("case2 unexpectedly opened");
    } catch (err) {
      console.log("case2", err.message, "ms", Date.now() - started, "gotos", op.gotos.length);
    }
  }

  {
    const op = fakePage("op", "https://mail.google.com/mail/u/0/#inbox");
    const selected = fakePage("sel", "https://mail.google.com/mail/u/2/#inbox");
    const extra = fakePage("u1", "https://mail.google.com/mail/u/1/#inbox");
    const { scoped, pages } = makeBrowser(op, [selected, extra]);
    setProtectedTargetLookup(() => ["op"]);
    const page = await openLikeSend(scoped, op, 2);
    console.log("case3 adopted", page.id, page.url(), "closed", pages.map((p) => `${p.id}:${p.closed}`).join(" | "));
    const page2 = await openLikeSend(scoped, op, 2);
    console.log("case3 again", page2.id, page2.closed, "op", op.url(), op.closed);
  }

  {
    const op = fakePage("op", "https://mail.google.com/mail/u/0/#inbox");
    const { scoped, pages } = makeBrowser(op, []);
    op.goto = async function goto(target) {
      this.gotos.push(String(target));
      pages.push(fakePage(`new${this.gotos.length}`, String(target).replace("?compose=new", "")));
    };
    setProtectedTargetLookup(() => ["op"]);
    const started = Date.now();
    const page = await openLikeSend(scoped, op, 2);
    console.log("case4", page.id, page.url(), "ms", Date.now() - started, "gotos", op.gotos.length, "pages", pages.map((p) => `${p.id}:${p.closed}:${p.url()}`).join(" | "));
    const page2 = await openLikeSend(scoped, op, 2);
    console.log("case4 again", page2.id, page2.url(), "pages", pages.filter((p) => !p.closed).map((p) => `${p.id}:${p.url()}`).join(" | "));
  }

  {
    // Campaign-like: session stays on unselected tab. Selected inbox exists.
    // After first open, closeExtra may close the selected tab if keep is wrong.
    const op = fakePage("op", "https://mail.google.com/mail/u/0/#inbox");
    const selected = fakePage("sel", "https://mail.google.com/mail/u/2/#inbox");
    const { scoped, pages } = makeBrowser(op, [selected]);
    setProtectedTargetLookup(() => ["op"]);
    for (let i = 0; i < 4; i += 1) {
      const page = await openLikeSend(scoped, op, 2);
      console.log("case5 round", i, "using", page.id, page.url(), "live", pages.filter((p) => !p.closed).map((p) => `${p.id}:${p.url()}`).join(" | "));
    }
  }

  setProtectedTargetLookup(() => []);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
