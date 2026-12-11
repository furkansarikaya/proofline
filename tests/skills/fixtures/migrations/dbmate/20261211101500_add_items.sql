-- migrate:up
create table items (
  id serial primary key,
  name text not null
);

-- migrate:down
drop table items;
