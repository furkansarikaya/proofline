-- +goose Up
-- +goose StatementBegin
CREATE TABLE items (id serial PRIMARY KEY, name text NOT NULL);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE items;
-- +goose StatementEnd
