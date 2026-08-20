# Utility Extension

Five personal browser tweaks in one Chrome extension, each with its own on/off
switch.

| Feature | Where | What it does |
| --- | --- | --- |
| Hide X promoted posts | x.com, twitter.com | Removes sponsored posts from the timeline |
| Clean new tab | New tab page | Blank page with your own wallpaper |
| URL redirector | Sites you name | Rewrites URLs using rules you write |
| YouTube shortcuts | youtube.com | One-click Watch later, save, and remove buttons |
| Blur AI side panels | chatgpt.com, claude.ai, perplexity.ai | Blurs the chat sidebar until you hover it |

## Install

1. Open `chrome://extensions`
2. Turn on **Developer mode**
3. **Load unpacked**, and pick this folder

The settings page opens on first install. It is also reachable from the gear in
the toolbar popup.

This is built to be loaded unpacked, not published. A single extension that both
replaces the new tab page and hides ads would be rejected from the Chrome Web
Store under the [single purpose policy](https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines-faq),
which also forbids a new-tab-override extension from having a toolbar button at
all. Publishing would mean splitting Clean New Tab into its own listing, and the
rest would still read as multi-purpose.

## URL redirector

Rules are entirely yours: the extension ships with **no** rules and no built-in
opinion about any site. Each rule is a match pattern and a target template.

```
From:  *://medium.com/*
To:    https://freedium-mirror.cfd/{url}
Min path segments: 2
```

Placeholders: `{url}`, `{url_encoded}`, `{url_noscheme}`, `{host}`, `{path}`,
`{path_query}`.

Match patterns: `*://example.com/*`, `*://*.example.com/*`,
`https://example.com/@*`, or bare `example.com`. A leading `www.` is ignored.

**Min path segments** keeps section and home pages out of it - an article at
`/@author/slug` has 2. Two guards stop a rule from redirecting its own output:
a rule never fires on a page already served from its target origin, and never on
a URL that already contains that origin.

With the feature toggled off, rules still apply when you **reload** a page, so
you can keep redirects off and trigger them on demand.

### Links clicked in Gmail

Gmail, Outlook, Facebook and Reddit rewrite outbound links to point at their own
tracker, which then answers with a redirect. Chrome only reports the tracker URL
before the navigation, so a rule matching the real destination would never run -
pasting a Medium link would redirect, clicking the same link in an email would
not. **Follow link wrappers** (on by default) reads the destination out of the
wrapper before the rules run, so both behave the same.

Shorteners that reveal their destination only after a round trip (`t.co`,
`lnkd.in`, `bit.ly`) carry no URL to read, so they are handled separately: any
navigation that arrives somewhere via a redirect is matched against the rules on
arrival.

## Keeping it working

Three features depend on markup owned by someone else. Each one puts the fragile
part in settings so a break is a settings edit rather than a code change.

- **X** detects `[data-testid="placementTracking"]` plus exact label text
  (`Ad`, `Promoted`, `Sponsored`). If X changes its markup, paste a selector
  into **Extra CSS selectors**.
- **YouTube** drives YouTube's own three-dot menus - no API key, no OAuth, and
  your session is reused as-is. The menu wording it looks for is editable, which
  is also how you make it work in a non-English interface.
- **Blur panels** finds the sidebar by shape (tall, narrow, pinned to an edge)
  rather than by class name, because these sites ship obfuscated markup. A
  selector box per site overrides it.

## Tests

```bash
npm install
npm test
```

Six suites: URL matching, settings merge, redirector rule resolution including
the loop guards, and DOM-level tests of the X, blur, and YouTube content scripts
against realistic markup (jsdom). `npm install` is only for the tests - the
extension itself has no dependencies and no build step.

Loading the extension into Chrome from the command line is not possible to
automate: Chrome 151 ignores `--load-extension` entirely.
