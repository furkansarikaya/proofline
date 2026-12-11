'use strict';
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.removeColumn('Items', 'legacy');
  },
  async down(queryInterface, Sequelize) {
    await queryInterface.addColumn('Items', 'legacy', {
      type: Sequelize.STRING
    });
  }
};
