'use strict';

const express = require('express');
const router = express.Router();
const comentarioController = require('../controllers/comentarioController');
const { isAuth } = require('../middlewares/auth');

router.post('/insert', isAuth, comentarioController.create);
router.get('/findBy', isAuth, comentarioController.getByReferencia);

module.exports = router;
