defmodule App.Repo.Migrations.CreateItems do
  use Ecto.Migration

  def up do
    create table(:items) do
      add :name, :string
      add :menu_id, references(:menus, on_delete: :nothing)

      timestamps(type: :utc_datetime)
    end

    create index(:items, [:menu_id])
  end

  def down do
    drop table(:items)
  end
end
