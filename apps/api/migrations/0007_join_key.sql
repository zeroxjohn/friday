-- Sharing v2 (docs/share-v2.md): the key of a board's join link, <BASE_URL>/b/<board_id>#k=<join_key>. 22 base62
-- characters, about 131 random bits. The server sets it when "Anyone with the link can join" turns on and the board has
-- no key yet, and sets a new one when the owner resets the link: every join link made before stops working, and
-- nobody on the board is removed. null: the board never had its switch on.
alter table board_share add column join_key text;

-- Open invites by address: the library read and the join call bind every open invite for the caller's verified email.
create index board_member_invite_idx on board_member (email) where user_id is null;
