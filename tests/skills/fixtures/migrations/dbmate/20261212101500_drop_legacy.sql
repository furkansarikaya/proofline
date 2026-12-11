-- migrate:up
drop table legacy_items;

-- migrate:down
create table legacy_items (
  id serial primary key
);
