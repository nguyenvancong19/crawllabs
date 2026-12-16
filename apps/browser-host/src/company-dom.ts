/** Runs inside the page. Keep this function self-contained for Playwright serialization. */
export function readCompanyCards() {
  const excluded = 'header,footer,nav,aside,[class*="recommend"],[class*="related"],[class*="guess"],[id*="recommend"],[data-ad],[data-sponsored],.ad,.advertisement';
  const cardSelector = '[data-company-id],[data-member-id],.sm-offer-item,[class*="company-card"],[class*="companyCard"],[class*="company-item"],[class*="companyItem"],[class*="supplier-card"],[class*="supplier-item"]';
  const rootSelector = '#sm-company-list,#company-list,.sm-offer-list,[data-role="company-list"],[class*="company-list"],[class*="companyList"],[class*="supplier-list"],[class*="supplierList"]';
  const helpers = {
    visible(node: Element) {
      for (let element: Element | null = node; element; element = element.parentElement) {
        const style = window.getComputedStyle(element);
        if (element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true" || style.display === "none" || style.visibility === "hidden") return false;
      }
      return true;
    },
    shop(value: string) {
      try {
        const u = new URL(value, location.href);
        return /^https?:$/.test(u.protocol) && !u.username && !u.password && !u.port && /^[a-z0-9-]+\.1688\.com$/i.test(u.hostname)
          && !/^(?:www|s|search|detail|work|login|passport|member|cbu|sale|page|view|m|winport|buy|cart)\./i.test(u.hostname) ? `https://${u.hostname}/` : null;
      } catch { return null; }
    },
    text(element: Element) { return (element.textContent ?? "").replace(/\s+/g, " ").trim(); },
  };
  const { visible, shop, text } = helpers;
  const links: { url: string; text: string; context: string; role: "result" }[] = [];
  const seen = new Set<string>(), cards = new Set<Element>();
  const roots = Array.from(document.querySelectorAll(`${rootSelector},${cardSelector}`)).filter(node => !node.closest(excluded) && visible(node)).slice(0, 300);
  for (const root of roots) {
    for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]")).slice(0, 500)) {
      if (anchor.closest(excluded) || !visible(anchor)) continue;
      const url = shop(anchor.href); if (!url) continue;
      let card = anchor.closest(cardSelector);
      if (!card) {
        // An unlabelled list item must still be a small, single-company block.
        let cursor: Element | null = anchor.parentElement;
        while (cursor && cursor !== root) {
          const hosts = new Set(Array.from(cursor.querySelectorAll<HTMLAnchorElement>('a[href]')).map(a => shop(a.href)).filter(Boolean));
          if (hosts.size !== 1 || text(cursor).length > 6000) break;
          card = cursor;
          if (/^(LI|ARTICLE)$/.test(cursor.tagName)) break;
          cursor = cursor.parentElement;
        }
      }
      if (!card || card.closest(excluded) || !visible(card)) continue;
      const shops = new Set(Array.from(card.querySelectorAll<HTMLAnchorElement>('a[href]')).filter(a => !a.closest(excluded)).map(a => shop(a.href)).filter(Boolean));
      if (shops.size !== 1 || !shops.has(url)) continue;
      if (card.querySelectorAll("*").length > 2000) continue;
      const copy = card.cloneNode(true) as Element;
      const originals = Array.from(card.querySelectorAll("*")), clones = Array.from(copy.querySelectorAll("*"));
      originals.forEach((element, index) => { if (!visible(element)) clones[index]?.remove(); });
      copy.querySelectorAll(`${excluded},script,style,[hidden],[aria-hidden="true"]`).forEach(node => node.remove());
      const identity = Array.from(copy.querySelectorAll('[class*="company-name"],[class*="companyName"],[class*="shop-name"],[class*="supplier-name"]')).map(text).join(" ");
      // Separate each product preview so brand/product evidence cannot cross between offers.
      const offers = Array.from(copy.querySelectorAll<HTMLAnchorElement>('a[href*="detail.1688.com/offer/"]'));
      const contexts = offers.length ? offers.map(a => [identity, text(a), a.getAttribute("title"), a.querySelector("img")?.getAttribute("alt")].filter(Boolean).join(" ")) : [text(copy)];
      for (const context of contexts) {
        const cleaned = context.replaceAll("\0", "").slice(0, 3000);
        if (!cleaned.trim()) continue;
        const key = `${url}\n${cleaned}`; if (seen.has(key)) continue;
        seen.add(key); cards.add(card);
        links.push({ url, text: text(anchor).slice(0, 500) || identity.slice(0, 500), context: cleaned, role: "result" });
        if (links.length >= 300) break;
      }
      if (links.length >= 300) break;
    }
    if (links.length >= 300) break;
  }
  const current = document.querySelector('.fui-paging-num .current,.fui-paging-current,[aria-current="page"],.pagination .active,.paging .active');
  const currentText = current ? text(current) : "";
  const activePage = /^\d+$/.test(currentText) ? Number(currentText) : null;
  return { links, cards: cards.size, active_page: activePage };
}
