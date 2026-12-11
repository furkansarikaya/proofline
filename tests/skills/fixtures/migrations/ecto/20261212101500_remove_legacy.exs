defmodule App.Repo.Migrations.RemoveLegacy do
  use Ecto.Migration

  def change do
    alter table(:items) do
      remove :legacy
    end
  end
end
