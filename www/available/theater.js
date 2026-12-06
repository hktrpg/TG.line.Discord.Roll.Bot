'use strict';

module.exports = {
    reserved: ['/theater', '/theater.html'],
    beforeJson(www) {
        require('../../modules/theater/routes').mountTheater(www);
    }
};
