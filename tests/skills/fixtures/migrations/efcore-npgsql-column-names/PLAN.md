## Data

destructive: no

| step | phase | operation | object | destructive | reversible | rollback | lock |
|---|---|---|---|---|---|---|---|
| S1 | expand | create_table | language | no | yes | EF down migration drops the new table; safe only before the owner has entered data | new object, no readers; milliseconds |
| S2 | expand | create_table | fixed_text_translation | no | yes | EF down migration drops the new table (before language, because of the FK); safe only before the owner has entered data | new object; the FK locks only the new `language` table; milliseconds |
| S3 | expand | insert | language | no | yes | removed together with the table by the EF down migration | row lock on one new row; milliseconds |
| S4 | expand | create_index | language | no | yes | removed together with the table by the EF down migration | SHARE lock on a new one-row table; milliseconds |
| S5 | expand | create_index | fixed_text_translation | no | yes | removed together with the table by the EF down migration | SHARE lock on a new empty table; milliseconds |
| S6 | expand | deploy | language | no | yes | deploy the previous API version; the new tables stay unused | none; the API is deployed after `migrate.sh` |
