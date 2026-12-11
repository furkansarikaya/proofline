-- +goose Up
-- +goose StatementBegin
DROP TABLE legacy_items;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE TABLE legacy_items (id serial PRIMARY KEY);
-- +goose StatementEnd
