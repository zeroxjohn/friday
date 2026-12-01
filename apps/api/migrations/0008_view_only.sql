-- Sharing v2 (docs/share-v2.md): "Anyone can edit". The board link always works, with its key: a signed-in person who
-- opens it is on the board. via_link 1: this person got on by the link, not by an invite. While the owner's switch
-- (board_share.join_by_link) is off, such a person can view the board and not change it; on, they edit as an invited
-- person does. An invited person always edits.
alter table board_member add column via_link integer not null default 0;
