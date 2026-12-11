class RemoveLegacyFromItems < ActiveRecord::Migration[8.0]
  def change
    remove_column :items, :legacy, :string
  end
end
