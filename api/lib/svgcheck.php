<?php
declare(strict_types=1);

// The server's own check of an upload. The page cleans files with assets/encoder.js, but a
// request can come from anywhere, so nothing executable passes here either.
final class SvgCheck
{
    public const MAX_BYTES = 10 * 1024 * 1024; // the same limit as assets/publish.js
    public const MAX_CODE_BYTES = 256 * 1024;
    public const MAX_TAGS = 200000;
    public const MAX_ATTRIBUTES = 500; // on one element
    private const SVG_NS = 'http://www.w3.org/2000/svg';
    private const FORBIDDEN = ['script', 'handler', 'listener', 'iframe', 'object', 'embed'];
    private const ANIMATION = ['set', 'animate', 'animatetransform', 'animatemotion', 'animatecolor'];

    // Returns whether the file carries a behaviour block. Throws PublisherError otherwise.
    public static function check(string $svg): bool
    {
        if ($svg === '') {
            throw self::refuse('The file is empty.');
        }
        if (strlen($svg) > self::MAX_BYTES) {
            throw new PublisherError('The file is larger than 10 MB.', 413);
        }
        if (str_contains($svg, "\0") || !mb_check_encoding($svg, 'UTF-8')) {
            throw self::refuse('The file must be encoded in UTF-8.');
        }
        // libxml2 must read the same characters as the checks below, so no other encoding may be
        // declared, not even in a declaration too odd for this pattern.
        if (preg_match('~\A(?:\xEF\xBB\xBF)?+<\?xml\s~i', $svg) !== 0
            && preg_match('~\A(?:\xEF\xBB\xBF)?+<\?xml\s++version\s*+=\s*+["\'][\d.]++["\'](?:\s++encoding\s*+=\s*+["\']utf-8["\'])?+(?:\s++standalone\s*+=\s*+["\'](?:yes|no)["\'])?+\s*+\?>~i', $svg) !== 1) {
            throw self::refuse('The file must be encoded in UTF-8.');
        }
        // Far above any real drawing; keeps the tree's memory and the walk below bounded.
        if (substr_count($svg, '<') > self::MAX_TAGS) {
            throw self::refuse('The file has too many elements.');
        }
        // Two limits before libxml2 sees the file, because it compares every attribute of an element
        // with all the others. The quantifiers are possessive, so neither search backtracks; a
        // result of false means PCRE gave up. First, a DOCTYPE may declare nothing: it could add
        // attributes that are not in the text. It can only follow white space, instructions and comments.
        $prolog = '(?:\xEF\xBB\xBF)?+(?:\s++|<\?(?:[^?]++|\?(?!>))*+\?>|<!--(?:[^-]++|-(?!->))*+-->)*+';
        if (preg_match('~\A' . $prolog . '<!DOCTYPE(?:[^"\'\[>]++|"[^"]*+"|\'[^\']*+\')*+\[~', $svg) !== 0) {
            throw self::refuse('The file declares XML entities, which are not accepted.');
        }
        $attribute = '\s++[^\s=<>"\']++\s*+=\s*+(?:"[^"<]*+"|\'[^\'<]*+\')';
        if (preg_match('~(?(DEFINE)(?<a>' . $attribute . '))<[^\s<>!?/="\']++(?&a){' . (self::MAX_ATTRIBUTES + 1) . '}~', $svg) !== 0) {
            throw self::refuse('An element has too many attributes.');
        }
        $doc = self::parse($svg);
        $root = $doc->documentElement;
        if ($root === null || $root->localName !== 'svg' || $root->namespaceURI !== self::SVG_NS) {
            throw self::refuse('The file is not an SVG drawing.');
        }
        $blocks = [];
        // Not getElementsByTagName('*'): PHP 8.2 walks that live list from the root at every step.
        foreach ((new DOMXPath($doc))->query('//*') as $element) {
            self::checkElement($element);
            if ($element->namespaceURI === self::SVG_NS && $element->localName === 'metadata' && $element->hasAttribute('data-isvg-version')) {
                $blocks[] = $element;
            }
        }
        if (count($blocks) > 1) {
            throw self::refuse('The file has more than one behaviour block.');
        }
        if ($blocks !== []) {
            self::checkBlock($blocks[0]);
        }
        return $blocks !== [];
    }

    private static function parse(string $svg): DOMDocument
    {
        $doc = new DOMDocument();
        $before = libxml_use_internal_errors(true);
        try {
            // No LIBXML_NOENT, DTDLOAD or PARSEHUGE: entities are not substituted, nothing
            // external is read, and libxml's size limits stay on.
            $ok = $doc->loadXML($svg, LIBXML_NONET);
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($before);
        }
        if (!$ok) {
            throw self::refuse('The file is not well-formed XML.');
        }
        if ($doc->encoding !== null && strcasecmp($doc->encoding, 'UTF-8') !== 0) {
            throw self::refuse('The file must be encoded in UTF-8.');
        }
        if ($doc->doctype !== null && ((string) $doc->doctype->internalSubset !== '' || $doc->doctype->entities->length > 0)) {
            throw self::refuse('The file declares XML entities, which are not accepted.');
        }
        // Browsers act only on names that XML reserves, such as xml-stylesheet. Editors leave others.
        foreach ((new DOMXPath($doc))->query('//processing-instruction()') as $instruction) {
            if (stripos($instruction->nodeName, 'xml') === 0) {
                throw self::refuse('The file has an XML processing instruction, such as a linked style sheet.');
            }
        }
        return $doc;
    }

    private static function checkElement(DOMElement $element): void
    {
        $name = strtolower($element->localName);
        if (in_array($name, self::FORBIDDEN, true)) {
            throw self::refuse("The file still contains a <$name> element.");
        }
        $animates = in_array($name, self::ANIMATION, true);
        foreach ($element->attributes as $attribute) {
            $attr = strtolower($attribute->localName);
            if (str_starts_with($attr, 'on')) {
                throw self::refuse('The file still contains an event handler attribute.');
            }
            // Browsers ignore whitespace and control characters inside a URL scheme.
            $value = strtolower((string) preg_replace('/[\x00-\x20\x7f-\x9f]+/u', '', $attribute->value));
            if (preg_match('/^(javascript|vbscript):/', $value)
                || ($animates && preg_match('/(javascript|vbscript):/', $value))) {
                throw self::refuse('The file still contains a script link.');
            }
            if (in_array($attr, ['href', 'src', 'to', 'from', 'by', 'values'], true)
                && preg_match('~(^|;)data:(?!image/(png|jpe?g|gif|webp|avif)[;,])~', $value)) {
                throw self::refuse('The file has a data link that is not a PNG, JPEG, GIF, WebP or AVIF image.');
            }
            if ($animates && $attr === 'attributename' && preg_match('/(^|:)on/', $value)) {
                throw self::refuse('The file animates an event handler attribute.');
            }
        }
    }

    private static function checkBlock(DOMElement $block): void
    {
        foreach ($block->childNodes as $child) {
            if (!$child instanceof DOMText) { // DOMCdataSection extends DOMText
                throw self::refuse('The behaviour block must contain only text.');
            }
        }
        $code = $block->textContent;
        if ($block->getAttribute('data-isvg-version') !== '1') {
            throw self::refuse('The behaviour block has an unknown version.');
        }
        if ($block->hasAttribute('data-isvg-autoplay') && !in_array($block->getAttribute('data-isvg-autoplay'), ['self', 'tour'], true)) {
            throw self::refuse('The behaviour block has an unknown autoplay value.');
        }
        if (strlen($code) > self::MAX_CODE_BYTES) {
            throw self::refuse('The code is larger than 256 KB.');
        }
        if (!hash_equals(hash('sha256', $code), $block->getAttribute('data-isvg-sha256'))) {
            throw self::refuse('The code does not match its checksum.');
        }
    }

    private static function refuse(string $message): PublisherError
    {
        return new PublisherError($message, 422);
    }
}
