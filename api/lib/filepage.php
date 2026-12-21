<?php
declare(strict_types=1);

// Everything the author types that ends up in a page name or in wikitext goes through here.
final class FilePage
{
    public const REQUIRED_CATEGORY = 'Interactive SVG';
    private const MAX_CATEGORIES = 20;
    private const MAX_DESCRIPTION_BYTES = 8000;
    private const LICENSES = ['cc-by-sa-4.0' => 'cc-by-sa-4.0', 'cc-by-4.0' => 'cc-by-4.0', 'cc0' => 'cc-zero'];
    // Characters MediaWiki forbids in titles, or treats as namespace and subpage separators.
    private const NOT_IN_NAMES = '/[#<>\[\]{}|:\/\\\\\p{Cc}\x{FFFD}\x{200E}\x{200F}\x{2028}-\x{202E}\x{2066}-\x{2069}]+/u';

    public static function fileName(string $input): string
    {
        $name = self::text($input);
        $name = (string) preg_replace('/^\s*(file|image)\s*:/i', '', $name);
        $name = (string) preg_replace('/\.svg\s*$/i', '', $name);
        $name = (string) preg_replace('/[\s_]+/u', ' ', $name);
        $name = (string) preg_replace([self::NOT_IN_NAMES, '/%(?=[0-9a-f]{2})/i', '/&(?=[a-z0-9]+;)/i', '/~{3,}/'], '-', $name);
        $name = trim($name, " .-");
        if ($name === '') {
            throw new PublisherError('Give the file a name.', 422);
        }
        $name = mb_strtoupper(mb_substr($name, 0, 1)) . mb_substr($name, 1) . '.svg';
        if (strlen($name) > 240) {
            throw new PublisherError('The file name is too long.', 422);
        }
        return $name;
    }

    /** @param mixed[] $categories */
    public static function wikitext(string $user, string $description, string $date, string $license, array $categories, bool $hasCode): string
    {
        $description = trim(self::text($description));
        if ($description === '') {
            throw new PublisherError('Describe what the drawing shows.', 422);
        }
        if (strlen($description) > self::MAX_DESCRIPTION_BYTES) {
            throw new PublisherError('The description is too long.', 422);
        }
        if (!isset(self::LICENSES[$license])) {
            throw new PublisherError('Choose one of the licences on the page.', 422);
        }
        $lines = array_map(self::escape(...), preg_split('/\R/u', $description));
        $text = implode('<br>', $lines);
        if ($hasCode) {
            $text .= '<br><br>This file carries readable JavaScript code in its metadata. Wikimedia Commons does not run that code'
                . ' and shows the drawing as it is stored. ' . Config::SITE . '/ runs the code in a sandbox.';
        }
        $user = self::escape($user);
        $page = "== {{int:filedesc}} ==\n{{Information\n|description=$text\n|date=" . self::date($date)
            . "\n|source={{own}}\n|author=[[User:$user|$user]]\n|permission=\n|other versions=\n}}\n\n"
            . "== {{int:license-header}} ==\n{{self|" . self::LICENSES[$license] . "}}\n\n";
        foreach (self::categories($categories) as $category) {
            $page .= "[[Category:$category]]\n";
        }
        return $page;
    }

    // Allows letters, digits and harmless punctuation; everything else becomes a character
    // reference, which displays the same but can never be markup, a template, a signature or a link.
    public static function escape(string $text): string
    {
        $text = (string) preg_replace("/'(?=')|(?<=')'/", "\u{E000}", $text);
        $text = (string) preg_replace_callback(
            "/[^\\p{L}\\p{M}\\p{N} .,()!?%+\\/'\"-]/u",
            static fn (array $m): string => '&#' . ($m[0] === "\u{E000}" ? 39 : mb_ord($m[0], 'UTF-8')) . ';',
            $text
        );
        // "ISBN 123" and friends link by themselves unless the space is written differently.
        return (string) preg_replace('/\b(RFC|PMID|ISBN)\s+(?=\d)/u', '$1&#32;', $text);
    }

    private static function date(string $date): string
    {
        if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', $date, $m) || !checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
            throw new PublisherError('The date must look like 2026-12-31.', 422);
        }
        return $date;
    }

    /** @param mixed[] $input @return string[] */
    private static function categories(array $input): array
    {
        $found = [self::REQUIRED_CATEGORY => true];
        foreach ($input as $category) {
            if (!is_string($category)) {
                throw new PublisherError('A category name is not valid.', 422);
            }
            $name = (string) preg_replace('/^\s*category\s*:/i', '', self::text($category));
            $name = trim((string) preg_replace('/[\s_]+/u', ' ', $name));
            if ($name === '') {
                continue;
            }
            if (preg_match('/[#<>\[\]{}|\p{C}]/u', $name) || preg_match('/%[0-9a-f]{2}|&[#a-z0-9]+;|~{3}|^\./i', $name) || strlen($name) > 240) {
                throw new PublisherError('A category name has characters that Commons does not allow.', 422);
            }
            $found[mb_strtoupper(mb_substr($name, 0, 1)) . mb_substr($name, 1)] = true;
        }
        if (count($found) > self::MAX_CATEGORIES) {
            throw new PublisherError('Use at most 20 categories.', 422);
        }
        return array_map(strval(...), array_keys($found));
    }

    private static function text(string $input): string
    {
        if (!mb_check_encoding($input, 'UTF-8')) {
            throw new PublisherError('The text is not valid UTF-8.', 422);
        }
        if (class_exists(Normalizer::class)) {
            $input = Normalizer::normalize($input, Normalizer::FORM_C) ?: $input;
        }
        return (string) preg_replace('/[^\P{Cc}\r\n\t]|\p{Co}/u', '', $input);
    }
}
