# Feeds for the feed pickup's tests

Every feed here is invented: the expert, the articles, the hosts (all under `.example`) and the ids. None was copied from a real feed. The Expert Index's real feed address is not known to us; `expert-index-author.*` are written the way an author's article feed of such a site would likely be, in each of the three forms the pickup reads.

- `expert-index-author.rss.xml`, `.atom.xml`, `.json`: one expert's two long articles, in RSS 2.0 (with `content:encoded`), Atom and JSON Feed 1.1.
- `messy.rss.xml`: what real feeds get wrong: a byte-order mark, HTML that was not escaped, an item with only a link, one with neither id nor link, the same guid twice, dates in old forms, entities, an empty title.
- `hostile.rss.xml`: what a feed may try: a document type that defines entities to blow up, script, frames, handlers, a picture and an SVG from elsewhere, `javascript:` and `data:` links, a form, and a name that is not the expert's.
