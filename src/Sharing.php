<?php
declare(strict_types=1);
namespace InkLists;

use PDO;

/**
 * Who sees a list: only its maker, everyone, or the people its maker chose. Sync::VISIBLE applies it to every
 * read and edit. The maker is always in list_people, so nobody can lose their own list. A list that someone may
 * not see gets the same answer as one that does not exist.
 */
final class Sharing
{
    public function __construct(private readonly PDO $pdo) {}

    /** For the sharing page. Only someone who can change it hears the names of people it is not shared with. */
    public function show(array $me, string $listId): array
    {
        $list = $this->visible($me, $listId);
        $can = $this->canChange($me, $list);
        $people = array_map(static fn(array $p): array => ['id' => $p['id'], 'name' => $p['name'],
            'sees' => $list['audience'] === 'everyone' || (bool)$p['chosen']], $this->people($listId));
        $sees = array_values(array_filter($people, static fn(array $p): bool => $p['sees']));
        return ['shared' => $list['audience'] === 'everyone' ? 'everyone' : (count($sees) > 1 ? 'chosen' : 'me'),
            'maker' => $list['maker'], 'can_change' => $can, 'people' => $can ? $people : $sees];
    }

    /** @param mixed $with 'me', 'everyone' or a list of people's ids */
    public function change(array $me, string $listId, mixed $with): void
    {
        if ($with !== 'me' && $with !== 'everyone' && !(is_array($with) && array_filter($with, 'is_string') === $with)) {
            throw new HttpError(422, 'bad_sharing', 'Choose who can see the list.');
        }
        Db::write($this->pdo, function () use ($me, $listId, $with): void {
            $list = $this->visible($me, $listId);
            if (!$this->canChange($me, $list)) {
                throw new HttpError(403, 'not_your_list', "Only {$list['maker']}, who made this list, can change who sees it.");
            }
            $keep = [$list['created_by'], $me['id'], ...(is_array($with) ? $with : [])];
            $added = false;
            foreach ($this->people($listId) as $p) {
                $added = $added || (!$p['chosen'] && ($with === 'everyone' || in_array($p['id'], $keep, true)));
            }
            $rev = Sync::nextRev($this->pdo);
            Db::run($this->pdo, 'UPDATE lists SET audience = ?, rev = ? WHERE id = ?', [$with === 'everyone' ? 'everyone' : 'chosen', $rev, $listId]);
            Db::run($this->pdo, 'DELETE FROM list_people WHERE list_id = ?', [$listId]);
            Db::run($this->pdo, 'INSERT INTO list_people SELECT ?, id FROM people WHERE id IN (SELECT value FROM json_each(?)) AND (active = 1 OR id = ?)',
                [$listId, json_encode($keep, JSON_THROW_ON_ERROR), $list['created_by']]);
            if ($added && $list['audience'] !== 'everyone') {
                // Their phones are past these rows, so without a new revision they would never be sent.
                Db::run($this->pdo, 'UPDATE items SET rev = ? WHERE list_id = ?', [$rev, $listId]);
            }
        });
    }

    /** Someone left or came back: phones must hear whether their lists are still shared with anyone. */
    public static function peopleChanged(PDO $pdo, string $personId): void
    {
        Db::run($pdo, 'UPDATE lists SET rev = ? WHERE id IN (SELECT list_id FROM list_people WHERE person_id = ?)', [Sync::nextRev($pdo), $personId]);
    }

    private function visible(array $me, string $listId): array
    {
        return Db::row($this->pdo, 'SELECT l.*, p.name maker, p.active maker_active FROM lists l JOIN people p ON p.id = l.created_by WHERE l.id = ? AND '
            . Sync::VISIBLE, [$listId, $me['id']]) ?? throw new HttpError(404, 'no_list', 'That list was not found.');
    }

    /** Its maker. If they were removed, an admin who sees the list. */
    private function canChange(array $me, array $list): bool
    {
        return $list['created_by'] === $me['id'] || (!$list['maker_active'] && $me['is_admin']);
    }

    private function people(string $listId): array
    {
        return Db::all($this->pdo, 'SELECT p.id, p.name, EXISTS (SELECT 1 FROM list_people v WHERE v.list_id = ? AND v.person_id = p.id) chosen
            FROM people p WHERE p.active = 1 ORDER BY p.created_at, p.id', [$listId]);
    }
}
