class CreateItems < ActiveRecord::Migration[8.0]
  def up
    create_table :items do |t|
      t.string :name, null: false
      t.references :menu, null: false, foreign_key: true

      t.timestamps
    end
    add_index :items, :name
  end

  def down
    drop_table :items
  end
end
